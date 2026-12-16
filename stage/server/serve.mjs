// Avatar server: static files + tool endpoint.
//   GET  /tools   -> tool definitions (MCP shape)
//   POST /cmd     -> {"tool": "...", "args": {...}}, validated, then pushed to every open avatar page
//   POST /say     -> {"text": "...", "style": "...", "voice": "...", "cmds": [{tool,args}], "flush": false}: synthesize speech
//                    (style = how to say it, voice = Qwen voice for this line; Qwen only), queue it on the page, run cmds when the clip starts,
//                    show text as the subtitle. Replies {id, ms} once the audio is ready (ms = clip length).
//                    "sfx": "laugh" plays a random pre-recorded clip from stage/assets/sfx/laugh/ instead of TTS (no wait).
//                    "pause_ms": silence on the page before this clip starts (after the previous one ends).
//                    "board": tier board moves (see /board) to make while this clip plays.
//   POST /clip-started -> {"cue": "..."}: the avatar page says a clip with board moves began; the moves run once
//   POST /clip-ended {"n": 3}: the avatar page says it is done with the n-th /say message
//   GET  /idle    -> {idle, pages}: answers once every /say message has played, or after 20 s
//   GET  /playback/state -> immediate {idle, pages, engine}; startup checks must not wait on /idle
//   GET  /audio/:id -> the synthesized clip
//   GET  /events  -> Server-Sent Events stream the avatar page listens on
//   POST /chat    -> {"user": "...", "text": "..."}: show one chat message on the overlay (chat.html)
//   GET  /chat-events -> Server-Sent Events stream the chat overlay listens on
//   POST /board   -> {"action": "arm|grab|hover|place|reset", "card": "...", "tier": "..."}: move on the tier board (board.html)
//   GET  /board-events -> Server-Sent Events: the whole board, on connect and after every move
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { TOOLS, validate } from './catalog.mjs';
import { synth, engineName, warmup, ttsStatus } from '../tts/tts.mjs';
import { createBoard, playMoves, ACTIONS } from './board.mjs';
import { createControlRoutes, createControlRoom } from './control.mjs';
import { createPlaybackHub } from './playback.mjs';
import { createSpeechState } from './speech-state.mjs';
import { connectObs } from '../../shows/skits/skit.mjs';

// Static files: the pages and the assets, served at the site root (/board.html, /live2d/...), plus the catalog the avatar page imports.
const stage = join(import.meta.dirname, '..');
const project = join(stage, '..');
const statics = [join(stage, 'pages'), join(stage, 'assets')];
const aliases = { '/catalog.mjs': join(import.meta.dirname, 'catalog.mjs') };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.moc3': 'application/octet-stream' };
const port = process.env.PORT || 8080;
const playback = createPlaybackHub({ busy: () => ended < sent });
const pages = playback.pages;
const chatPages = new Set();
const boardPages = new Set();
const board = createBoard();   // the script is read at start; restart the server after editing it
const boardEvent = () => `data: ${JSON.stringify(board.state())}\n\n`;
const boardChanged = () => { for (const p of boardPages) p.write(boardEvent()); };
const cues = new Map();   // cue -> { moves, ms }, waiting for their clip to start
let nextCue = 1;
let sent = 0, ended = 0;   // /say messages pushed to the page, and the last one it finished playing
const idleWaiters = new Set();

const clips = new Map();   // id -> { body, type, ms }, dropped after 2 min
let nextId = 1;
const push = msg => playback.push(msg);

const json = (res, code, body) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

// A pre-recorded clip, e.g. a laugh: a random .ogg from stage/assets/sfx/<name>/. Files are named <anything>-<ms>ms.ogg.
async function sfxClip(name) {
  const dir = join(stage, 'assets', 'sfx', name);
  const files = (await readdir(dir).catch(() => [])).filter(f => f.endsWith('.ogg'));
  if (!files.length) return null;
  const f = files[Math.floor(Math.random() * files.length)];
  return { body: await readFile(join(dir, f)), type: 'audio/ogg', ms: +(f.match(/(\d+)ms\.ogg$/)?.[1] ?? 0) };
}

async function readBody(req) {
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > 1e5) throw new Error('body too large'); }
  return JSON.parse(s);
}

// The console's Start button: go live on YouTube through OBS (shows/skits/obs), find the live video for its chat,
// then run one show as a child of this server (its log goes to this terminal). The stream stops when the show ends.
const SHOWS = { tier: 'shows/tier-list/director.mjs', password: 'shows/password-game/main.mjs' };
let show = null, stopping = false;   // stopping: the console's Stop was pressed, so the show is not restarted
// The channel's live video: the console's YouTube setting, else YOUTUBE_CHANNEL_ID's /live page or an API search (100 quota units a try)
async function liveVideo(current, log) {
  if (current.youtube) return current.youtube;
  const channel = process.env.YOUTUBE_CHANNEL_ID, key = process.env.YOUTUBE_API_KEY;
  if (!channel || !key) { log('no live URL and no YOUTUBE_CHANNEL_ID in .env: the show runs without YouTube chat'); return null; }
  for (let i = 0; i < 12; i++) {   // YouTube takes 10-60 s to put an incoming stream live
    await new Promise(r => setTimeout(r, 10_000));
    // the channel's /live page names the live (or ready) video at once; the API search can lag minutes behind
    const page = await fetch(`https://www.youtube.com/channel/${channel}/live`, { headers: { 'User-Agent': 'Mozilla/5.0' } }).then(r => r.text()).catch(() => '');
    const found = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/.exec(page)?.[1];
    if (found) return found;
    const q = new URLSearchParams({ part: 'id', channelId: channel, eventType: 'live', type: 'video', key });
    const j = await fetch(`https://www.googleapis.com/youtube/v3/search?${q}`).then(r => r.json()).catch(e => ({ error: { message: e.message } }));
    if (j.error) { log(`YouTube search failed (${j.error.message})`); continue; }
    if (j.items?.[0]) return j.items[0].id.videoId;
    log('waiting for the stream to go live on YouTube…');
  }
  log('the stream did not show up as live within 2 min: the show runs without YouTube chat');
  return null;
}
// A stream that was already live (started in OBS before Start) stays live after the show; one Start began, ends with it.
async function goLive(name, current) {
  const log = m => console.log(`console: ${m}`);
  let obs = null, ownStream = false;
  try {
    obs = await connectObs();
    if (!(await obs.call('GetStreamStatus')).outputActive) { await obs.call('StartStream'); ownStream = true; log('OBS: streaming started'); }
  } catch (e) { log(`not streaming (${e.message}); the show runs locally`); obs?.close(); obs = null; }
  const video = obs ? await liveVideo(current, log) : current.youtube;
  const endStream = () => ownStream ? obs.call('StopStream').then(() => log('OBS: streaming stopped'), () => {}).finally(() => obs.close()) : obs.close();
  if (stopping) { stopping = false; show = null; log('stopped before the show began'); if (obs) endStream(); return; }
  const args = [join(project, SHOWS[name]), ...(video ? ['--youtube', video] : [])];
  log(`starting ${SHOWS[name]}${video ? ` with YouTube chat of https://youtu.be/${video}` : ''}`);
  // The stream never stops for a crash: a show that fails is started again on the same stream (and chat).
  // Only a show that finishes (exit 0) ends the stream. Quick repeated crashes wait longer, up to a minute.
  let quickFails = 0;
  const run = () => {
    const startedAt = Date.now();
    show = spawn(process.execPath, args, { cwd: project, stdio: 'inherit',
      env: { ...process.env, AVATAR_URL: `http://localhost:${server.address().port}` } });
    show.on('error', error => console.error(`console: cannot start ${SHOWS[name]}: ${error.message}`));
    show.on('close', async code => {
      log(`${SHOWS[name]} ended (${code})`);
      if (code === 0 || stopping) {
        const now = stopping; show = null; stopping = false;
        // a few seconds for the last line to reach the stream, then end it (at once for Stop)
        if (obs) setTimeout(endStream, now ? 500 : 8000);
        return;
      }
      quickFails = Date.now() - startedAt < 60_000 ? quickFails + 1 : 0;
      const wait = Math.min(60_000, 5000 * 2 ** Math.max(0, quickFails - 1));
      log(`restarting ${SHOWS[name]} in ${wait / 1000} s; the stream stays on`);
      await new Promise(r => setTimeout(r, wait));
      // the show refuses to start over unfinished speech: give the player up to a minute to finish it
      for (let i = 0; i < 60 && pages.size && ended < sent; i++) await new Promise(r => setTimeout(r, 1000));
      // a show killed outright never closed its run: the control room drops it after 20 s without a heartbeat
      for (let i = 0; i < 30 && control.snapshot().status === 'running'; i++) await new Promise(r => setTimeout(r, 1000));
      if (stopping) {   // Stop was pressed while it waited
        show = null; stopping = false;
        if (obs) endStream();
        return;
      }
      run();
    });
  };
  run();
}
function launch({ show: name } = {}, current) {
  const fail = (message, status) => { throw Object.assign(new Error(message), { status }); };
  if (!Object.hasOwn(SHOWS, name)) fail('show must be tier or password', 400);
  if (show || current.status === 'running') fail('A show is already running', 409);
  show = 'starting';
  goLive(name, current).catch(e => { console.error(`console: start failed: ${e.message}`); show = null; });
  return { ok: true, show: name };
}
// The console's Stop: ends the show for good (no restart) and the stream with it.
function stopShow() {
  if (!show) throw Object.assign(new Error('No show is running'), { status: 409 });
  stopping = true;
  // /T: the show's own browser goes with it
  if (show !== 'starting') spawnSync('taskkill', ['/PID', String(show.pid), '/T', '/F']);
  const r = room.snapshot();   // a killed show never closes its run: end it now so Start works again
  if (r.status === 'running') room.update({ runId: r.runId, status: 'completed', activity: 'completed', phase: 'ending', phaseEndsAt: null });
  console.log('console: show stopped from the console');
  return { ok: true };
}
const room = createControlRoom();
const control = createControlRoutes({ readBody, json, room, launch, stop: stopShow });
// One bad request or callback must not take the whole stream down: log it and keep serving.
process.on('uncaughtException', e => console.error(`server: uncaught error (kept running): ${e.stack || e}`));
process.on('unhandledRejection', e => console.error(`server: unhandled rejection (kept running): ${e?.stack || e}`));
const speech = createSpeechState();
let synthesis = Promise.resolve();
let gameFrame;
const serializeSynth = fn => {
  const result = synthesis.then(fn);
  synthesis = result.catch(() => {});
  return result;
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (await control.handle(req, res, url.pathname)) return;

  if (url.pathname === '/playback/state') {
    if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
    return json(res, 200, { idle: ended >= sent, pages: pages.size, engine: engineName(), tts: ttsStatus() });
  }

  if (url.pathname === '/game/frame') {
    if (req.method === 'POST') {
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) return json(res, 403, { error: 'Local host only' });
      const current = control.snapshot();
      if (current.status !== 'running' || current.activityName !== 'password-game' || current.runId !== url.searchParams.get('runId'))
        return json(res, 409, { error: 'Game session is not active' });
      let size = 0; const buffers = [];
      try {
        for await (const chunk of req) { size += chunk.length; if (size > 4 * 1024 * 1024) return json(res, 413, { error: 'Frame too large' }); buffers.push(chunk); }
      } catch { if (!res.destroyed) json(res, 400, { error: 'Frame upload interrupted' }); return; }
      const data = Buffer.concat(buffers);
      if (data[0] !== 0xff || data[1] !== 0xd8) return json(res, 400, { error: 'JPEG required' });
      gameFrame = { data, runId: current.runId }; return json(res, 200, { ok: true });
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'GET or POST only' });
    if (!gameFrame || gameFrame.runId !== control.snapshot().runId) return json(res, 404, { error: 'No game frame yet' });
    return res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }).end(gameFrame.data);
  }

  if (url.pathname === '/speech/state') return json(res, 200, speech.snapshot(url.searchParams.get('runId')));
  if (url.pathname === '/speech/events') {
    const runId = url.searchParams.get('runId');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(speech.snapshot(runId))}\n\n`);
    const unsubscribe = speech.subscribe(clip => {
      if (clip.runId === runId) res.write(`data: ${JSON.stringify(speech.snapshot(runId))}\n\n`);
    });
    req.on('close', unsubscribe); return;
  }

  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    req.on('close', playback.connect(res, { watch: url.searchParams.get('watch') === '1' }));
    return;
  }
  if (url.pathname === '/playback/claim') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    try { return json(res, 200, playback.claim(body?.id)); }
    catch (error) { return json(res, error.status || 400, { error: error.message }); }
  }
  if (url.pathname === '/chat-events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    chatPages.add(res);
    req.on('close', () => chatPages.delete(res));
    return;
  }
  if (url.pathname === '/chat') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    const { user, text } = body ?? {};
    if (typeof user !== 'string' || !user || user.length > 25) return json(res, 400, { error: 'user must be 1-25 chars' });
    if (typeof text !== 'string' || !text || text.length > 200) return json(res, 400, { error: 'text must be 1-200 chars' });
    for (const p of chatPages) p.write(`data: ${JSON.stringify({ user, text })}\n\n`);
    return json(res, 200, { ok: true, pages: chatPages.size });
  }
  if (url.pathname === '/board-events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(boardEvent());
    boardPages.add(res);
    req.on('close', () => boardPages.delete(res));
    return;
  }
  if (url.pathname === '/board') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    const err = board.move(body ?? {});
    if (err) return json(res, 400, { error: err });
    boardChanged();
    return json(res, 200, { ok: true, pages: boardPages.size });
  }
  if (url.pathname === '/clip-started') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    if (speech.has(body?.n)) {
      if (!playback.isOwner(body.playerId)) return json(res, 409, { error: 'Not the active playback page' });
      speech.report(body.n, 'playing');
    }
    const due = cues.get(body?.cue);
    cues.delete(body?.cue);   // with several avatar pages open, the first report wins
    if (due) playMoves(board, due.moves, due.ms, boardChanged);   // the first move happens before the reply
    return json(res, 200, { ok: true, moves: due?.moves.length ?? 0 });
  }
  if (url.pathname === '/clip-ended') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    if (!Number.isInteger(body?.n) || body.n < 1 || body.n > sent) return json(res, 400, { error: 'n must be the number of a sent message' });
    if (speech.has(body.n)) {
      if (!playback.isOwner(body.playerId)) return json(res, 409, { error: 'Not the active playback page' });
      if (!['played', 'failed', 'cancelled'].includes(body.outcome)) return json(res, 400, { error: 'Playback outcome required' });
      speech.report(body.n, body.outcome);
    }
    ended = Math.max(ended, body.n);
    playback.settled();
    if (ended >= sent) for (const answer of idleWaiters) answer();
    return json(res, 200, { ok: true });
  }
  if (url.pathname === '/idle') {
    const answer = () => {
      clearTimeout(timer);
      idleWaiters.delete(answer);
      json(res, 200, { idle: ended >= sent, pages: pages.size });
    };
    let timer;
    if (ended >= sent || !pages.size) return answer();
    idleWaiters.add(answer);
    timer = setTimeout(answer, 20_000);
    req.on('close', () => { clearTimeout(timer); idleWaiters.delete(answer); });
    return;
  }
  if (url.pathname === '/tools') return json(res, 200, TOOLS);
  if (url.pathname === '/cmd') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    let cmd;
    try { cmd = await readBody(req); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    const args = cmd?.args ?? {};
    const err = validate(cmd?.tool, args);
    if (err) return json(res, 400, { error: err });
    push({ tool: cmd.tool, args });
    return json(res, 200, { ok: true, pages: pages.size });
  }
  if (url.pathname === '/say') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    const { text = '', style = '', voice = '', sfx = '', cmds = [], flush = false, pause_ms = 0, board: moves = [], utterance } = body ?? {};
    if (utterance && (typeof utterance.runId !== 'string' || !utterance.runId || utterance.runId.length > 100
      || typeof utterance.lineId !== 'string' || !utterance.lineId || utterance.lineId.length > 100
      || !Number.isInteger(utterance.part) || !Number.isInteger(utterance.parts)
      || utterance.part < 0 || utterance.parts < 1 || utterance.parts > 30 || utterance.part >= utterance.parts))
      return json(res, 400, { error: 'Invalid utterance metadata' });
    if (!Array.isArray(moves) || moves.length > 12 || !moves.every(m => ACTIONS.includes(m?.action))) return json(res, 400, { error: 'board must be a list of at most 12 board moves' });
    if (!Number.isInteger(pause_ms) || pause_ms < 0 || pause_ms > 5000) return json(res, 400, { error: 'pause_ms must be an integer 0-5000' });
    if (typeof style !== 'string' || style.length > 200) return json(res, 400, { error: 'style must be a string of at most 200 chars' });
    if (typeof voice !== 'string' || !/^\w{0,40}$/.test(voice)) return json(res, 400, { error: 'voice must be a voice name' });
    if (typeof sfx !== 'string' || !/^\w{0,40}$/.test(sfx)) return json(res, 400, { error: 'sfx must be a clip folder name' });
    if (typeof text !== 'string' || text.length > 500) return json(res, 400, { error: 'text must be a string of at most 500 chars' });
    if (!Array.isArray(cmds)) return json(res, 400, { error: 'cmds must be an array' });
    for (const c of cmds) { const err = validate(c?.tool, c?.args ?? {}); if (err) return json(res, 400, { error: err }); }
    let id = null, ms = 0, clip = null;
    if (sfx) {
      clip = await sfxClip(sfx);
      if (!clip) return json(res, 400, { error: `no clips in stage/assets/sfx/${sfx}` });
    } else if (text.trim()) {
      try { clip = await serializeSynth(() => synth(text, style, voice)); }
      catch (e) { return json(res, 502, { error: `tts failed: ${e.message}` }); }
    }
    if (clip) {
      id = String(nextId++); ms = clip.ms;
      clips.set(id, clip);
      setTimeout(() => clips.delete(id), 120_000);
    }
    let cue;
    if (moves.length) {
      cue = String(nextCue++);
      cues.set(cue, { moves, ms });
      setTimeout(() => cues.delete(cue), 600_000);
    }
    const n = ++sent;
    if (utterance) speech.register(n, { ...utterance, text });
    push({ say: { id, text, style, cmds, ms, flush, pause_ms, cue, n } });   // style: the page sets the volume from it
    return json(res, 200, { ok: true, id, n, ms, engine: engineName(), pages: pages.size });
  }
  if (url.pathname.startsWith('/audio/')) {
    const clip = clips.get(url.pathname.slice(7));
    if (!clip) return res.writeHead(404).end('not found');
    return res.writeHead(200, { 'Content-Type': clip.type }).end(clip.body);
  }

  let path = normalize(decodeURIComponent(url.pathname)).replace(/^([\\/]\.\.)+/, '');
  if (/[\\/]$/.test(path)) path += 'index.html';
  const files = aliases[url.pathname] ? [aliases[url.pathname]] : statics.map(dir => join(dir, path));
  for (const file of files) {
    const body = await readFile(file).catch(() => null);
    if (body) return res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' }).end(body);
  }
  res.writeHead(404).end('not found');
}).listen(port, '127.0.0.1', () => { console.log(`http://localhost:${server.address().port}/`); warmup(); });
server.on('close', () => control.close());
server.on('error', error => {
  console.error(`avatar: cannot listen on port ${port} (${error.code}). Set PORT to an available port and use the same AVATAR_URL for the Director.`);
  control.close(); process.exitCode = 1;
});

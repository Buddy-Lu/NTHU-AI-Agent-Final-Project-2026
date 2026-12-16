// One live Director session. No dialogue, model substitution, or persistent state.
import { videoId } from '../../chat/youtube.mjs';
export const PHASES = ['opening', 'rant', 'chat', 'reaction', 'story', 'tangent', 'fast', 'extend', 'final-board', 'ending', 'game'];
const activePhases = new Set(['rant', 'chat', 'reaction', 'story', 'tangent', 'fast', 'game']);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const text = (v, max = 200) => typeof v === 'string' && v.length <= max;
const integer = v => Number.isInteger(v) && v >= 0;

export function createControlRoom({ now = Date.now, staleMs = 20_000 } = {}) {
  let state = { runId: null, status: 'idle', phase: 'opening', activity: 'ready', segment: null, card: null,
    segments: [], completed: 0, total: 0, segmentCompleted: 0, accelerated: false, phaseEndsAt: null, skip: null,
    extended: false, extensionDone: false, extend: null, whispers: [], error: null, lastSeen: null, revision: 0,
    bots: true, youtube: null, startedAt: null, chat: null };   // bots and youtube are settings of the server, kept across runs
  let whisperIds = new Map(), lastWhisperTurn = 0, lastWhisperDelivery = [];
  const listeners = new Set();
  const notify = () => { const s = snapshot(); for (const listener of listeners) listener(s); };
  function expire() {
    if (state.status === 'running' && now() - state.lastSeen > staleMs) {
      state = { ...state, status: 'disconnected', skip: null, extend: null, revision: state.revision + 1 };
      state.whispers = state.whispers.map(w => w.state === 'queued' ? { ...w, state: 'cancelled' } : w);
      notify();
    }
  }
  function snapshot() {
    expire();
    const canSkip = state.status === 'running' && activePhases.has(state.phase) && !!state.segment
      && state.segmentCompleted < state.segment.total && !state.skip && !state.accelerated;
    const canExtend = canSkip && !state.extend && !state.extended;
    const canWhisper = state.status === 'running' && state.phase !== 'ending';
    return structuredClone({ ...state, canSkip, canExtend, canWhisper, serverTime: now() });
  }
  function update(body) {
    if (!body || !text(body.runId, 100) || !body.runId) fail('runId is required');
    expire();
    const same = body.runId === state.runId;
    if (body.heartbeat === true) {
      if (!same || state.status !== 'running') fail('Director session is no longer active; restart the Director', 409);
      state.lastSeen = now();
      return snapshot();
    }
    if (!same && state.status === 'running') fail('Another Director is already running', 409);
    if (same && state.status !== 'running') fail('This Director session has ended; start a new run', 409);
    const next = same ? { ...state } : { runId: body.runId, status: 'running', phase: 'opening', activity: 'ready',
      segment: null, card: null, segments: [], completed: 0, total: 0, segmentCompleted: 0,
      accelerated: false, phaseEndsAt: null, skip: null, extended: false, extensionDone: false, extend: null,
      whispers: [], error: null, revision: state.revision, bots: state.bots, youtube: state.youtube, startedAt: now(), chat: null };
    const keys = ['status', 'phase', 'activity', 'segment', 'card', 'segments', 'completed', 'total',
      'segmentCompleted', 'accelerated', 'extended', 'extensionDone', 'phaseEndsAt', 'error', 'activityName', 'gameDetail', 'chat'];
    for (const k of keys) if (Object.hasOwn(body, k)) next[k] = body[k];
    if (!['running', 'completed', 'error'].includes(next.status) || !PHASES.includes(next.phase)
      || !['ready', 'generating', 'playback', 'chat', 'completed', 'error', 'tool'].includes(next.activity)) fail('Invalid Director phase or status');
    if (next.activityName !== undefined && !['tier-list', 'password-game'].includes(next.activityName)) fail('Invalid activity name');
    if (next.gameDetail !== undefined && !text(next.gameDetail, 300)) fail('Invalid game detail');
    if (![next.completed, next.total, next.segmentCompleted].every(integer) || next.completed > next.total) fail('Invalid progress');
    if (![next.accelerated, next.extended, next.extensionDone].every(v => typeof v === 'boolean')
      || (next.phaseEndsAt !== null && !Number.isFinite(next.phaseEndsAt))) fail('Invalid phase state');
    const segment = s => s && text(s.id, 100) && s.id && text(s.name) && integer(s.total) && s.total > 0;
    if (!Array.isArray(next.segments) || next.segments.length > 100 || !next.segments.every(segment)
      || new Set(next.segments.map(s => s.id)).size !== next.segments.length) fail('Invalid segments');
    if (next.segment !== null && (!segment(next.segment) || !next.segments.some(s => s.id === next.segment.id)
      || next.segmentCompleted > next.segment.total)) fail('Invalid current segment');
    if (next.card !== null && (!text(next.card.id, 100) || !next.card.id || !text(next.card.name)
      || !integer(next.card.index) || next.card.index < 1 || !next.segment || next.card.index > next.segment.total)) fail('Invalid current card');
    if (next.error !== null && !text(next.error, 1000)) fail('Invalid error');
    if (next.chat !== null && (!['off', 'waiting', 'reading', 'stopped'].includes(next.chat?.state)
      || (next.chat.error != null && !text(next.chat.error, 300)))) fail('Invalid chat state');
    if (next.segment?.id !== state.segment?.id || next.status !== 'running') { next.skip = null; next.extend = null; }
    else {
      if (state.skip) next.skip = { ...state.skip, state: next.accelerated ? 'applied' : state.skip.state };
      if (state.extend && state.extend.state !== 'cancelled') next.extend = { ...state.extend,
        state: next.extensionDone ? 'completed' : next.extended ? 'applied' : state.extend.state };
    }
    if (next.status !== 'running') next.whispers = next.whispers.map(w => w.state === 'queued' ? { ...w, state: 'cancelled' } : w);
    if (!same) { whisperIds = new Map(); lastWhisperTurn = 0; lastWhisperDelivery = []; }
    next.lastSeen = now(); next.revision = state.revision + 1;
    state = structuredClone(next); notify(); return snapshot();
  }
  function skip({ runId, segmentId } = {}) {
    const current = snapshot();
    if (!runId || runId !== state.runId || segmentId !== state.segment?.id || state.status !== 'running') fail('The run or segment has changed', 409);
    if (state.skip) return current; // Repeated clicks do not queue another action.
    if (!current.canSkip) fail('This segment cannot be accelerated now', 409);
    state.skip = { segmentId, state: 'pending' }; state.revision++;
    if (state.extend && state.extend.state !== 'completed') state.extend = { ...state.extend, state: 'cancelled' };
    notify(); return snapshot();
  }
  function extend({ runId, segmentId } = {}) {
    const current = snapshot();
    if (!runId || runId !== state.runId || segmentId !== state.segment?.id || state.status !== 'running') fail('The run or segment has changed', 409);
    if (state.skip || state.accelerated) fail('An accelerated segment cannot be extended', 409);
    if (state.extend) return current;
    if (!current.canExtend) fail('This segment cannot be extended now', 409);
    state.extend = { segmentId, state: 'pending' }; state.revision++;
    notify(); return snapshot();
  }
  function whisper(body = {}) {
    const current = snapshot();
    const { runId, requestId, text: raw } = body || {};
    if (!runId || runId !== state.runId || state.status !== 'running') fail('The Director run has changed', 409);
    if (!text(requestId, 100) || !requestId || !text(raw, 500) || !raw.trim()) fail('A requestId and 1–500 characters of text are required');
    const note = raw.trim();
    if (whisperIds.has(requestId)) {
      if (whisperIds.get(requestId) !== note) fail('This requestId was already used for another note', 409);
      return current;
    }
    if (!current.canWhisper) fail('The last LLM turn has already started', 409);
    if (state.whispers.filter(w => w.state === 'queued').length >= 5) fail('At most 5 whispers may wait for the next turn', 429);
    if (whisperIds.size >= 200) fail('This run has reached its whisper limit', 429);
    whisperIds.set(requestId, note);
    state.whispers = [...state.whispers, { id: requestId, text: note, state: 'queued', turnId: null }].slice(-20);
    state.revision++;notify();return snapshot();
  }
  function takeWhispers(body = {}) {
    const { runId, turnId } = body || {};
    snapshot();
    if (!runId || runId !== state.runId || state.status !== 'running') fail('The Director run has changed', 409);
    if (!Number.isInteger(turnId) || turnId < 1) fail('turnId must be a positive integer');
    if (turnId < lastWhisperTurn) fail('This LLM turn has already passed', 409);
    if (turnId === lastWhisperTurn) return structuredClone({ whispers: lastWhisperDelivery });
    lastWhisperTurn = turnId;
    lastWhisperDelivery = state.whispers.filter(w => w.state === 'queued').map(w => ({ ...w, state: 'delivered', turnId }));
    if (lastWhisperDelivery.length) {
      state.whispers = state.whispers.map(w => w.state === 'queued' ? { ...w, state: 'delivered', turnId } : w);
      state.revision++;notify();
    }
    return structuredClone({ whispers: lastWhisperDelivery });
  }
  // the YouTube live whose chat a show started from the console reads; null = none
  function youtube({ url } = {}) {
    if (url !== null && !text(url, 300)) fail('url must be a YouTube link or null');
    const id = url && videoId(url);
    if (url && !id) fail('Not a YouTube video link');
    state.youtube = id || null; state.revision++;
    notify(); return snapshot();
  }
  function bots({ on } = {}) {
    if (typeof on !== 'boolean') fail('on must be true or false');
    state.bots = on; state.revision++;
    notify(); return snapshot();
  }
  return { snapshot, update, skip, extend, whisper, takeWhispers, bots, youtube, expire,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
}

// Reuses the avatar server's body parser and JSON response helper.
// launch(body, snapshot) starts a show for the console's Start button (serve.mjs); without it /control/start is 404.
// stop() ends it for the Stop button; without it /control/stop is 404.
export function createControlRoutes({ readBody, json, room = createControlRoom(), launch, stop }) {
  const pages = new Set();
  const event = s => `data: ${JSON.stringify(s)}\n\n`;
  const unsubscribe = room.subscribe(s => { for (const p of pages) p.write(event(s)); });
  let ticks = 0;
  const timer = setInterval(() => {
    room.expire();
    if (++ticks % 15 === 0) for (const p of pages) p.write(': keepalive\n\n');
  }, 1000);
  timer.unref();
  async function handle(req, res, pathname) {
    if (!pathname.startsWith('/control/')) return false;
    try {
      const actions = { '/control/state': room.update, '/control/skip': room.skip, '/control/extend': room.extend,
        '/control/whisper': room.whisper, '/control/whisper/take': room.takeWhispers, '/control/bots': room.bots,
        '/control/youtube': room.youtube, ...(launch && { '/control/start': body => launch(body, room.snapshot()) }), ...(stop && { '/control/stop': () => stop() }) };
      if (!Object.hasOwn(actions, pathname) && pathname !== '/control/events') { json(res, 404, { error: 'not found' }); return true; }
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) fail('Local host only', 403);
      if (pathname === '/control/events') {
        if (req.method !== 'GET') fail('GET only', 405);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(event(room.snapshot())); pages.add(res);
        req.on('close', () => pages.delete(res)); return true;
      }
      if (pathname === '/control/state' && req.method === 'GET') { json(res, 200, room.snapshot()); return true; }
      if (req.method !== 'POST') fail('POST only', 405);
      if (!req.headers['content-type']?.startsWith('application/json')) fail('application/json required', 415);
      if (req.headers.origin) {
        let origin; try { origin = new URL(req.headers.origin).origin; } catch { fail('Invalid origin', 403); }
        if (origin !== `http://${req.headers.host}`) fail('Same-origin requests only', 403);
      }
      let body; try { body = await readBody(req); } catch { fail('Invalid JSON'); }
      json(res, 200, actions[pathname](body));
    } catch (e) { json(res, e.status || 500, { error: e.status ? e.message : 'Control request failed' }); }
    return true;
  }
  return { handle, snapshot: () => room.snapshot(), close() { clearInterval(timer); unsubscribe(); for (const p of pages) p.end(); pages.clear(); } };
}

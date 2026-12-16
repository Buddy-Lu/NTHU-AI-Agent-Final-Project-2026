// Real browser game, real decisions, real speech. node shows/password-game/main.mjs [--twitch channel] [--youtube video-url] [--quiet] [--headless]
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { mkdir, appendFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createGameBrowser, completed18 } from './browser.mjs';
import { createVision } from './vision.mjs';
import { runGameAgent } from './agent.mjs';
import { createSpeechQueue } from '../../shiori/speech.mjs';
import { createControlClient } from '../../stage/client/control-client.mjs';
import { createInbox, connectTwitch, channelName } from '../../chat/twitch.mjs';
import { connectLocal } from '../../chat/local.mjs';
import { connectYouTube, videoId } from '../../chat/youtube.mjs';
import { createGameChat } from './chat.mjs';
import { readAvatarStatus } from '../../stage/client/avatar-status.mjs';

try { process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url))); } catch (e) { if (e.code !== 'ENOENT') throw e; }

export async function passwordShow({ headless = false, quiet = false, channel, video, out, maxTurns = 180 } = {}) {
  const base = process.env.AVATAR_URL || 'http://localhost:8080', runId = randomUUID();
  const dir = resolve(out || join('output', 'password-game', new Date().toISOString().replace(/[:.]/g, '-')));
  await mkdir(dir, { recursive: true });
  let logging = Promise.resolve();
  const log = (event, value) => {
    const item = { at: new Date().toISOString(), event, ...value };
    logging = logging.then(() => appendFile(join(dir, 'events.jsonl'), JSON.stringify(item) + '\n'));
    logging.catch(() => {});
    if (event === 'decision') {
      console.log(`decision ${value.turnId}${['chat-only', 'hosting', 'commentary'].includes(value.mode) ? ` [${value.mode}]` : ''} (${value.ms} ms): ${value.content.filter(b => b.type === 'text').map(b => b.text).join(' | ')}`);
    } else if (event === 'tool_started') console.log(`  tool ${value.name}: ${JSON.stringify(value.input)}`);
    else if (event === 'tool_result') console.log(`  ${value.is_error ? 'ERROR' : 'result'}: ${value.is_error ? value.value.error : value.value.rules ? value.value.rules.filter(r => !r.passed).map(r => `rule ${r.number}`).join(', ') || 'all visible rules pass' : value.name}`);
  };
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is missing');
  const status = await readAvatarStatus(base);
  if (status.pages && !status.idle) throw new Error('Existing speech is still pending. Enable sound and let it finish; if the previous show was interrupted, restart the avatar server before starting another show.');
  const control = createControlClient(base, { runId });
  let browser, twitch, youtube, local, timer, frameBusy = false, showError, result, deskContext, desk;
  const ttsEngines = new Set();
  const started = Date.now();
  try {
    await control.update({ status: 'running', activityName: 'password-game', total: 18, phase: 'opening', gameDetail: 'Preparing browser' });
    browser = await createGameBrowser({ headless, artifactDir: dir, log });
    if (!status.pages) {
      deskContext = await browser.browser.newContext({ viewport: { width: 1500, height: 1000 } });
      desk = await deskContext.newPage();
      // No player page is open: play the voice from an avatar page in this browser. A click enables its audio.
      await desk.goto(`${base}/avatar.html`);
      await desk.waitForFunction(() => window.shioriAudio?.getState().ready, null, { timeout: 30_000 });
      await desk.locator('#stage').click({ position: { x: 25, y: 25 } });
      await desk.waitForFunction(() => window.shioriAudio.getState().enabled, null, { timeout: 15_000 });
      log('desk_ready', { autoOpened: true });
      await desk.screenshot({ path: join(dir, 'desk-start.png') });
    }
    const inbox = createInbox();
    const postChat = async message => {
      const r = await fetch(`${base}/chat`, { method: 'POST', body: JSON.stringify({ user: message.user, text: message.text }) });
      if (!r.ok) throw new Error('Chat overlay delivery failed');
    };
    const viewers = async m => { inbox.add(m); await postChat(m); log('viewer_chat', m); };
    if (channel) twitch = connectTwitch(channel, viewers);
    // talk.html: already on the overlay, so only answered
    local = connectLocal(base, m => { inbox.add(m); log('viewer_chat', { ...m, source: 'talk' }); });
    // the console's YouTube chat row: waiting -> reading, or stopped with the reason
    const chatState = s => control.update({ chat: s }).catch(() => {});
    if (video) youtube = connectYouTube(video, viewers, { onStop: e => chatState({ state: 'stopped', error: e.message.slice(0, 300) }) });
    if (youtube) { chatState({ state: 'waiting' }); youtube.joined.then(() => chatState({ state: 'reading' }), () => {}); }
    else chatState({ state: 'off' });
    const bots = createGameChat({ inbox, post: postChat, quiet, log, enabled: () => control.read().then(c => c.bots, () => true) });
    const record = async (body, reply) => {
      ttsEngines.add(reply.engine);
      if (reply.id) {
        const r = await fetch(`${base}/audio/${reply.id}`);
        if (!r.ok) throw new Error('Cannot save generated speech');
        await writeFile(join(dir, `audio-${reply.id}.${r.headers.get('content-type') === 'audio/wav' ? 'wav' : 'ogg'}`), Buffer.from(await r.arrayBuffer()));
      }
      log('audio_ready', { text: body.text || '', style: body.style, utterance: body.utterance, ...reply });
    };
    const speech = createSpeechQueue({ base, runId, log, record, linePauseMs: 300 });
    // Preview uses the same browser, but never issues actions or changes the selected tab.
    const sendFrame = async () => {
      if (frameBusy || !browser) return;
      frameBusy = true;
      try {
        const bytes = await browser.frame();
        if (bytes) await fetch(`${base}/game/frame?runId=${encodeURIComponent(runId)}`, { method: 'POST', body: bytes,
          headers: { 'Content-Type': 'image/jpeg' }, signal: AbortSignal.timeout(5000) });
      } catch {} finally { frameBusy = false; }
    };
    timer = setInterval(sendFrame, 500);
    const controller = new AbortController();
    const stop = () => controller.abort(new Error('Operator stopped the show'));
    process.once('SIGINT', stop);
    try {
      result = await runGameAgent({ browser, vision: createVision({ browser, log }), speech, inbox, log,
        maxTurns, signal: controller.signal, takeWhispers: id => control.takeWhispers(id),
        getControl: () => control.read(), onState: state => control.update(state),
        onObservation: async observation => { await bots(observation); await sendFrame(); } });
      if (!completed18(result.observation)) throw new Error('Final observation does not verify all first 18 rules');
      await browser.gamePage.screenshot({ path: join(dir, 'complete-18.png'), fullPage: true });
      if (desk) await desk.screenshot({ path: join(dir, 'desk-complete.png') });
      console.log(`Completed all first 18 rules in ${Math.round((Date.now() - started) / 1000)} s. Evidence: ${dir}`);
    } finally { process.removeListener('SIGINT', stop); }
  } catch (error) {
    showError = error;
    log('show_error', { error: error.message });
    if (browser) {
      if (desk) await desk.screenshot({ path: join(dir, 'desk-failure.png') }).catch(() => {});
      await browser.gamePage.screenshot({ path: join(dir, 'failure.png'), fullPage: true }).catch(() => {});
      await writeFile(join(dir, 'last-observation.json'), JSON.stringify(browser.lastGameObservation || {}, null, 2));
    }
    throw error;
  } finally {
    clearInterval(timer); twitch?.close(); youtube?.close(); local?.close();
    await control.close(showError);
    await writeFile(join(dir, 'summary.json'), JSON.stringify({ runId, completed: !!result?.completed && !showError,
      error: showError?.message, elapsedMs: Date.now() - started, turns: result?.turns,
      ttsEngines: [...ttsEngines], voiceModel: process.env.VOICE_MODEL || 'claude-sonnet-5-5',
      visionModel: process.env.VISION_MODEL || 'claude-haiku-5-5', browserTool: '@playwright/mcp',
      browserSource: 'https://github.com/microsoft/playwright-mcp', observation: result?.observation || browser?.lastGameObservation }, null, 2));
    await logging;
    await deskContext?.close().catch(() => {});
    await browser?.close();
  }
  return { ...result, evidence: dir };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const take = flag => { const i = args.indexOf(flag); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const rawChannel = take('--twitch'), rawVideo = take('--youtube'), out = take('--out'), turns = take('--max-turns');
  const channel = rawChannel && channelName(rawChannel);
  const video = rawVideo && videoId(rawVideo);
  const invalid = args.filter(a => !['--headless', '--quiet'].includes(a));
  if (invalid.length || (rawChannel && !channel) || (rawVideo && !video)) { console.error('Usage: node shows/password-game/main.mjs [--twitch channel] [--youtube video-url] [--quiet] [--headless] [--out directory] [--max-turns N]'); process.exitCode = 1; }
  else passwordShow({ channel, video, out, headless: args.includes('--headless'), quiet: args.includes('--quiet'),
    maxTurns: turns ? Number(turns) : 180 }).catch(error => { console.error(`password-game: ${error.message}`); process.exitCode = 1; });
}

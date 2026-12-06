// Real desk/avatar/audio in Chromium, SAPI protocol markers only; never counts as a Qwen/model run.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createSpeechQueue } from '../agent/speech.mjs';
import { loadScript } from '../script/script.mjs';
import { runGameAgent } from '../game/agent.mjs';
import { GAME_URL } from '../game/browser.mjs';
import { createControlClient } from '../director/control-client.mjs';

if (process.platform !== 'win32') { console.log('desk SAPI check requires Windows'); process.exit(0); }
const out = 'game/runs/desk-check'; await mkdir(out, { recursive: true });
const server = spawn(process.execPath, ['avatar/serve.mjs'], { cwd: new URL('../', import.meta.url),
  env: { ...process.env, PORT: '0', TTS_ENGINE: 'sapi' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const stdout = createInterface({ input: server.stdout });
let browser, control;
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Desk test server startup timeout')), 10000);
    stdout.on('line', line => { if (line.startsWith('http://')) { clearTimeout(timer); resolve(line.trim().replace(/\/$/, '')); } });
    server.once('exit', () => { clearTimeout(timer); reject(new Error('Desk test server exited')); });
  });
  const post = async (path, value) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    assert.equal(r.status, 200, path); return r.json();
  };
  browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  await page.goto(base);
  await page.locator('#audio:not([disabled])').waitFor({ timeout: 45000 });
  await page.frameLocator('#avatar-frame').locator('body').click({ position: { x: 25, y: 25 } });
  await page.locator('#audio').filter({ hasText: '靜音' }).waitFor();
  const segment = { id: 'game', name: 'The Password Game', total: 18 };
  control = createControlClient(base, { runId: 'desk-test' });
  await control.update({ activityName: 'password-game', status: 'running', phase: 'game',
    activity: 'ready', segment, segments: [segment], total: 18 });
  await page.locator('#activity-title').filter({ hasText: 'The Password Game' }).waitFor();
  assert.equal(await page.locator('#board-frame').isVisible(), false);
  const preview = await browser.newPage();
  await preview.setContent('<h1>Browser preview protocol test</h1>');
  const frame = await preview.screenshot({ type: 'jpeg' });
  const frameReply = await fetch(base + '/game/frame?runId=desk-test', { method: 'POST', body: frame });
  assert.equal(frameReply.status, 200);
  await page.waitForFunction(() => document.querySelector('#game-image').naturalWidth > 0);
  await preview.close();
  await post('/chat', { user: 'protocol_test', text: 'overlay marker' });
  await page.frameLocator('iframe[title="觀眾與 Bot 聊天室"]').locator('.msg').filter({ hasText: 'overlay marker' }).waitFor();
  await post('/control/whisper', { runId: 'desk-test', requestId: 'one', text: 'private marker' });
  const delivered = await post('/control/whisper/take', { runId: 'desk-test', turnId: 1 });
  assert.equal(delivered.whispers[0].state, 'delivered');
  await post('/control/extend', { runId: 'desk-test', segmentId: 'game' });
  await post('/control/state', { runId: 'desk-test', extended: true, extensionDone: true });
  await post('/control/skip', { runId: 'desk-test', segmentId: 'game' });
  await post('/control/state', { runId: 'desk-test', accelerated: true, extended: false });

  const events = [];
  const q = createSpeechQueue({ base, runId: 'desk-speech', guard: async () => true, linePauseMs: 300, log: (event, data) => events.push({ at: Date.now(), event, ...data }) });
  const initial = { url: GAME_URL, rules: [], password: '', dead: false };
  const passed = { ...initial, rules: Array.from({ length: 18 }, (_, i) => ({ number: i + 1, passed: true })) };
  let actionAt, actionFinishedAt, secondDecisionAt, nextDecisionAt, hostingDecisionAt, decisions = 0, expectedLines = 0;
  const protocolBrowser = {
    lastGameObservation: initial,
    async observe() { return this.lastGameObservation; },
    async execute({ actions }) {
      if (actions[0].op === 'navigate') return initial;
      actionAt = Date.now();
      await page.getByRole('tab', { name: '角色操控', exact: true }).click();
      assert.equal(await page.locator('#character-controls').isVisible(), true);
      await page.getByRole('tab', { name: '節目控制', exact: true }).click();
      await page.screenshot({ path: out + '/desk-game.png' });
      actionFinishedAt = Date.now();
      return this.lastGameObservation = passed;
    },
  };
  const client = { messages: { stream(body) {
    decisions++;
    const interlude = typeof body.messages[0]?.content === 'string' && body.messages[0].content.startsWith('{');
    if (decisions === 2) secondDecisionAt = Date.now();
    if (interlude) hostingDecisionAt = Date.now();
    else if (decisions > 2) nextDecisionAt = Date.now();
    const text = decisions === 1 ? '[neutral] (flat) Opening marker one\n[happy] (flat) Opening marker two\n'
      : decisions === 2 ? '[neutral] (flat) Playback marker A\n[smug] (flat) I will switch to character controls\n[happy] (flat) This final playback marker keeps speaking while the next decision gets ready in the background\n'
      : interlude ? '[neutral] (flat) The hosting marker continues the same observed scene\n[teasing] (flat) This follow up keeps the conversation connected while the operation finishes\n'
      : '[happy] (flat) Ending marker goodbye\n';
    expectedLines += text.trim().split('\n').length;
    const content = [{ type: 'text', text }, ...(decisions === 2 ? [{ type: 'tool_use', id: 'desk-action', name: 'browser',
      input: { after_line: 2, actions: [{ op: 'click', target: 'protocol-only' }] } }] : [])];
    return {
      async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text } }; },
      async finalMessage() { return { content, stop_reason: decisions === 2 ? 'tool_use' : 'end_turn', usage: {} }; },
    };
  } } };
  const result = await runGameAgent({ browser: protocolBrowser, speech: q, client, maxTurns: 6 });
  assert.equal(result.completed, true);
  const speech = await fetch(base + '/speech/state?runId=desk-speech').then(r => r.json());
  assert.equal(speech.lines.length, expectedLines); assert.ok(speech.lines.every(l => l.status === 'played'));
  const end = id => Math.max(...speech.lines.find(l => l.lineId === id).clips.map(c => c.endedAt));
  const openingEnd = end('1:2'), secondEnd = end('2:2');
  const openingLastStart = Math.min(...speech.lines.find(l => l.lineId === '1:2').clips.map(c => c.startedAt));
  const thirdStart = Math.min(...speech.lines.find(l => l.lineId === '2:3').clips.map(c => c.startedAt));
  const thirdEnd = end('2:3');
  assert.ok(thirdStart - secondEnd >= 280, 'real playback preserves the configured inter-line pause');
  const source = speech.lines.filter(l => l.lineId.startsWith(`${decisions - 1}:`)).at(-1);
  const nextDecisionSourceStart = Math.min(...source.clips.map(c => c.startedAt)), nextDecisionSourceEnd = end(source.lineId);
  assert.ok(secondDecisionAt >= openingLastStart && secondDecisionAt < openingEnd, 'next decision is prefetched during the opening final line');
  assert.ok(actionAt >= openingEnd, 'the entire opening still plays before the first game action');
  assert.ok(actionAt >= secondEnd, 'optional tool cue still waits for B to finish');
  assert.ok(nextDecisionAt >= nextDecisionSourceStart && nextDecisionAt >= actionFinishedAt && nextDecisionAt < nextDecisionSourceEnd,
    'next normal decision starts during the last spoken line, after tools finish');
  if (hostingDecisionAt) assert.ok(hostingDecisionAt >= thirdStart && hostingDecisionAt < actionFinishedAt, 'hosting may start while the real operation is pending');

  // Failed audio must be reported as failed, never as a successful anchor.
  await page.route(base + '/audio/*', route => route.fulfill({ status: 404, body: 'injected audio error' }));
  q.enqueue(decisions + 1, '[neutral] (flat) Failed playback protocol marker');
  await assert.rejects(q.waitLine(decisions + 1, 1), /failed/);
  await page.unroute(base + '/audio/*');
  await control.update({ status: 'completed', phase: 'ending', activity: 'completed', completed: 18, segmentCompleted: 18 });
  await post('/control/state', { runId: 'tier-test', status: 'running', phase: 'opening', activity: 'ready', total: 25 });
  await page.locator('#activity-title').filter({ hasText: 'Tier List', exact: true }).waitFor();
  assert.equal(await page.locator('#board-frame').isVisible(), true);
  assert.equal(await page.locator('#game-view').isVisible(), false);
  const card = loadScript().cards.find(c => c.id === 'sol');
  await post('/board', { action: 'arm', card: card.id, tier: card.first_tier });
  await post('/board', { action: 'grab' }); await post('/board', { action: 'hover', tier: card.first_tier }); await post('/board', { action: 'place' });
  await page.frameLocator('#board-frame').getByText(card.name, { exact: true }).waitFor();
  await page.screenshot({ path: out + '/desk-tier.png' });
  await writeFile(out + '/result.json', JSON.stringify({ passed: true, tts: 'sapi-development',
    checks: ['game preview', 'chat overlay', 'whisper', 'extend/accelerate', 'full opening playback barrier',
      'optional end-of-line cue', ...(hostingDecisionAt ? ['speech-only hosting while tool pending'] : []),
      'next decision overlaps actual final-line playback after tools finish', 'decode failure cannot trigger tool', 'switch back to tier list', 'real board movement', 'character tabs'],
    openingLastStart, openingEnd, secondDecisionAt, actionAt, actionFinishedAt, secondEnd, thirdStart, thirdEnd,
    hostingDecisionAt, nextDecisionSourceLineId: source.lineId, nextDecisionSourceStart, nextDecisionSourceEnd, nextDecisionAt, events }, null, 2));
  console.log('desk ok: real avatar/audio, final-line decision overlap, optional cues, opening, preview, controls/chat, audio failure and tier-list return');
} finally {
  await control?.close();
  await browser?.close(); stdout.close();
  if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
}

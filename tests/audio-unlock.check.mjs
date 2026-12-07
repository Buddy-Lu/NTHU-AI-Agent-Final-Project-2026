// Isolated suspended-Web-Audio regression. Simulated autoplay lock, native audio and
// real click/start/end events; silent local WAV, no LLM or TTS inference.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';

const server = spawn(process.execPath, ['avatar/serve.mjs'], { cwd: new URL('../', import.meta.url),
  env: { ...process.env, PORT: '0', TTS_ENGINE: 'sapi' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const output = createInterface({ input: server.stdout });
let browser;
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Audio test server startup timeout')), 10000);
    output.on('line', line => { if (line.startsWith('http://')) { clearTimeout(timer); resolve(line.trim().replace(/\/$/, '')); } });
    server.once('exit', () => { clearTimeout(timer); reject(new Error('Audio test server exited')); });
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  // Headless/browser autoplay policies vary. Reproduce the reported suspended
  // state deterministically and hold resume until an actual trusted click.
  await page.addInitScript(() => {
    const NativeAudioContext = window.AudioContext;
    window.AudioContext = class extends NativeAudioContext {
      constructor(...args) {
        super(...args);
        this.suspend();
        const resumeNative = this.resume.bind(this), waiting = [];
        let unlocked = false;
        this.resume = () => unlocked ? resumeNative() : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
        addEventListener('pointerdown', event => {
          if (!event.isTrusted) return;
          unlocked = true;
          for (const promise of waiting.splice(0)) resumeNative().then(promise.resolve, promise.reject);
        }, { capture: true });
      }
    };
  });
  const wav = Buffer.alloc(44 + 3200);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(3200, 40);
  await page.route(base + '/audio/*', route => route.fulfill({ status: 200, contentType: 'audio/wav', body: wav }));
  await page.goto(base + '/avatar.html');
  await page.waitForFunction(() => window.shioriAudio?.getState().ready, undefined, { timeout: 45000 });
  assert.equal(await page.evaluate(() => window.shioriAudio.getState().context), 'suspended');
  const response = await fetch(base + '/say', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sfx: 'laugh', utterance: { runId: 'audio-unlock-test', lineId: '1:1', part: 0, parts: 1 } }) });
  assert.equal(response.status, 200);
  await page.waitForTimeout(400);
  const before = await fetch(base + '/speech/state?runId=audio-unlock-test').then(r => r.json());
  assert.equal(before.lines[0].status, 'queued', 'locked audio must not be falsely reported as playing');
  assert.equal(await page.locator('#playback-status').isVisible(), true);
  const clickedAt = Date.now();
  await page.locator('body').click({ position: { x: 25, y: 25 } });
  await page.waitForFunction(async () => {
    const state = await fetch('/speech/state?runId=audio-unlock-test').then(r => r.json());
    return state.lines[0]?.status === 'played';
  }, undefined, { timeout: 8000 });
  const after = await fetch(base + '/speech/state?runId=audio-unlock-test').then(r => r.json());
  assert.ok(after.lines[0].clips[0].startedAt >= clickedAt);
  assert.equal(await page.evaluate(() => window.shioriAudio.getState().context), 'running');
  console.log('audio unlock ok: simulated autoplay lock stays queued; real click resumes native playback and start/end acknowledgements; no model/TTS calls');
} finally {
  await browser?.close(); output.close();
  if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
}

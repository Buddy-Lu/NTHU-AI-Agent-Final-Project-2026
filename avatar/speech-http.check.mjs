import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { readAvatarStatus } from '../director/avatar-status.mjs';

await assert.rejects(readAvatarStatus('http://test', { request: async () => { throw new Error('connection refused'); } }), /Cannot reach the avatar server/);
await assert.rejects(readAvatarStatus('http://test', { request: async () => ({ status: 404, ok: false }) }), /server is running.*needs an update/);
await assert.rejects(readAvatarStatus('http://test', { request: async () => ({ status: 503, ok: false }) }), /HTTP 503.*reachable/);
await assert.rejects(readAvatarStatus('http://test', { request: async () => ({ status: 200, ok: true, json: async () => { throw new Error('invalid'); } }) }), /not valid JSON/);
await assert.rejects(readAvatarStatus('http://test', { request: async () => ({ status: 200, ok: true, json: async () => ({ pages: 1 }) }) }), /Unexpected avatar status/);

const server = spawn(process.execPath, ['avatar/serve.mjs'], { cwd: new URL('../', import.meta.url),
  env: { ...process.env, PORT: '0', TTS_ENGINE: 'sapi' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const output = createInterface({ input: server.stdout });
let reader, abort;
try {
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Test server startup timeout')), 10000);
    output.on('line', line => { if (line.startsWith('http://')) { clearTimeout(timer); resolve(line.trim().replace(/\/$/, '')); } });
    server.once('exit', () => { clearTimeout(timer); reject(new Error('Test server exited')); });
  });
  const post = async (path, body, expected = 200) => {
    const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, expected, path); return r.json();
  };
  abort = new AbortController();
  reader = (await fetch(base + '/events', { signal: abort.signal })).body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  let content = first;
  while (!content.includes('"playback"')) content += new TextDecoder().decode((await reader.read()).value);
  const role = content.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6))).find(m => m.playback).playback;
  const utterance = { runId: 'test', lineId: '1:1', part: 0, parts: 2 };
  const a = await post('/say', { text: '', utterance });
  // Reproduce the startup bug: the live player has pending speech, so /idle waits.
  // The new status endpoint must return busy immediately instead of timing out as "offline".
  const idleAbort = new AbortController(); let idleAnswered = false;
  const waiting = fetch(base + '/idle', { signal: idleAbort.signal }).then(() => { idleAnswered = true; }, () => {});
  try {
    const busy = await readAvatarStatus(base, { timeoutMs: 1000 });
    assert.equal(busy.idle, false); assert.equal(busy.pages, 1);
    assert.equal(idleAnswered, false, 'legacy /idle still waits while the status probe returns immediately');
    await post('/playback/state', {}, 405);
  } finally { idleAbort.abort(); await waiting; }
  await post('/clip-started', { n: a.n, playerId: 'wrong' }, 409);
  await post('/clip-started', { n: a.n, playerId: role.id });
  await post('/clip-ended', { n: a.n, playerId: role.id }, 400);
  await post('/clip-ended', { n: a.n, playerId: role.id, outcome: 'played' });
  const state = () => fetch(base + '/speech/state?runId=test').then(r => r.json());
  assert.equal((await state()).lines[0].status, 'queued');
  const b = await post('/say', { text: '', utterance: { ...utterance, part: 1 } });
  await post('/clip-ended', { n: b.n, playerId: role.id, outcome: 'failed' });
  assert.equal((await state()).lines[0].status, 'failed');
  await post('/clip-ended', { n: b.n, playerId: role.id, outcome: 'played' });
  assert.equal((await state()).lines[0].status, 'failed', 'later duplicate cannot turn failure into success');
  assert.equal((await fetch(base + '/idle').then(r => r.json())).idle, true, 'legacy idle still drains failed audio');
  assert.equal((await readAvatarStatus(base)).idle, true);
  console.log('speech HTTP ok: immediate busy/idle startup status, offline/update errors, active-player checks, outcomes, part grouping, immutable failure, legacy idle');
} finally {
  abort?.abort(); await reader?.cancel().catch(() => {}); output.close();
  if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; }
}

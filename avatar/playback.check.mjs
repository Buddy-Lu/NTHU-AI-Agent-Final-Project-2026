// Exercise the real HTTP/SSE server with two independent playback connections.
// Empty clips test delivery and completion without LLM calls or generated audio.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

const server = spawn(process.execPath, ['avatar/serve.mjs'], {
  cwd: new URL('../', import.meta.url), env: { ...process.env, PORT: '0', TTS_ENGINE: 'sapi' },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
let errors = '';
server.stderr.on('data', chunk => { errors += chunk; });
const output = createInterface({ input: server.stdout });
const clients = [];
try {
  const base = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out: ' + errors)), 10_000);
    output.on('line', line => { if (line.startsWith('http://')) { clearTimeout(timeout); resolve(line.trim().replace(/\/$/, '')); } });
    server.once('exit', () => { clearTimeout(timeout); reject(new Error('Server exited: ' + errors)); });
  });
  const post = async (path, body, status = 200) => {
    const response = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, status, path);
    return response.json();
  };
  async function connect() {
    const controller = new AbortController(), messages = [], waiters = new Set();
    const response = await fetch(base + '/events', { signal: controller.signal });
    const reader = response.body.getReader(), decoder = new TextDecoder();
    const task = (async () => {
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let end; (end = buffer.indexOf('\n\n')) >= 0; buffer = buffer.slice(end + 2)) {
          const event = buffer.slice(0, end);
          if (!event.startsWith('data: ')) continue;
          messages.push(JSON.parse(event.slice(6)));
          for (const notify of [...waiters]) notify();
        }
      }
    })().catch(error => { if (!controller.signal.aborted) throw error; });
    const client = {
      close() { controller.abort(); }, task,
      next(predicate, timeoutMs = 2000) {
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => { waiters.delete(check); reject(new Error('No matching SSE event: ' + predicate.toString())); }, timeoutMs);
          function check() {
            const index = messages.findIndex(predicate);
            if (index < 0) return;
            clearTimeout(timeout); waiters.delete(check); resolve(messages.splice(index, 1)[0]);
          }
          waiters.add(check); check();
        });
      },
    };
    clients.push(client);
    client.role = (await client.next(m => m.playback)).playback;
    return client;
  }

  const a = await connect(), b = await connect();
  assert.equal(a.role.active, true);
  assert.equal(b.role.active, false);
  assert.notEqual(a.role.id, b.role.id);

  await post('/say', { text: '' });
  const first = (await a.next(m => m.say)).say;
  await assert.rejects(b.next(m => m.say, 150), /No matching/);
  assert.equal((await post('/playback/claim', { id: b.role.id })).pending, true);
  await post('/say', { text: '' });
  const second = (await a.next(m => m.say)).say;
  assert.equal(second.n, first.n + 1);
  await post('/clip-ended', { n: first.n });
  await assert.rejects(b.next(m => m.playback?.active, 150), /No matching/);
  await post('/clip-ended', { n: second.n });
  assert.equal((await b.next(m => m.playback?.active)).playback.pending, false);

  await post('/say', { text: '' });
  const third = (await b.next(m => m.say)).say;
  assert.equal(third.n, second.n + 1);
  await assert.rejects(a.next(m => m.say, 150), /No matching/);
  await post('/clip-ended', { n: third.n });
  assert.deepEqual(await (await fetch(base + '/idle')).json(), { idle: true, pages: 2 });

  await post('/cmd', { tool: 'avatar_look', args: { x: 0, y: 0 } });
  await Promise.all([a, b].map(client => client.next(m => m.tool === 'avatar_look')));
  b.close(); await b.task;
  await a.next(m => m.playback?.active);
  await post('/playback/claim', { id: b.role.id }, 409);
  await post('/say', { text: '' });
  const fourth = (await a.next(m => m.say)).say;
  assert.equal(fourth.n, third.n + 1);
  await post('/clip-ended', { n: fourth.n });
  await assert.rejects(a.next(m => m.say, 150), /No matching/);
  console.log('playback ok: single delivery across connections, queued handoff, command broadcast, disconnect and stale player IDs');
} finally {
  for (const client of clients) client.close();
  await Promise.allSettled(clients.map(client => client.task));
  output.close();
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
}

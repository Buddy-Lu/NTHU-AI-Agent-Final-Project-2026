// Control state, HTTP transport and Director scheduling. No generated/preset dialogue or network services.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createControlRoom, createControlRoutes } from './control.mjs';
import { createControlClient } from './control-client.mjs';
import { runShow, waitIdle, PAUSE_MS, EXTEND_PAUSE_MS } from './director.mjs';
import { createBoard } from '../avatar/board.mjs';
import { createInbox } from '../chat/twitch.mjs';
import { loadScript } from '../script/script.mjs';
import { loadPersona } from '../persona/persona.mjs';

const script = loadScript();
const descriptor = id => {
  const s = script.segments.find(s => s.id === id);
  return { id: s.id, name: s.name, total: s.cards.length };
};
const frontier = descriptor('frontier'), china = descriptor('china');
const start = { runId: 'test-run', status: 'running', phase: 'rant', activity: 'generating',
  segment: frontier, card: { id: 'sol', name: script.cards.find(c => c.id === 'sol').name, index: 4 },
  segments: [frontier, china], total: frontier.total + china.total };
let clock = 0;
const room = createControlRoom({ now: () => clock });
assert.equal(room.snapshot().status, 'idle');
room.update(start);
assert.ok(room.snapshot().canSkip);
assert.ok(room.snapshot().canExtend);
const extension = room.extend({ runId: start.runId, segmentId: frontier.id });
assert.equal(extension.extend.state, 'pending');
assert.equal(room.extend({ runId: start.runId, segmentId: frontier.id }).revision, extension.revision);
const pending = room.skip({ runId: start.runId, segmentId: frontier.id });
assert.equal(pending.skip.state, 'pending');
assert.equal(pending.extend.state, 'cancelled');
assert.throws(() => room.extend({ runId: start.runId, segmentId: frontier.id }), /accelerated/);
assert.equal(room.skip({ runId: start.runId, segmentId: frontier.id }).revision, pending.revision);
assert.throws(() => room.skip({ runId: start.runId, segmentId: china.id }), /changed/);
assert.throws(() => room.update({ ...start, runId: 'another-run' }), /already running/);
room.update({ runId: start.runId, accelerated: true });
assert.equal(room.snapshot().skip.state, 'applied');
assert.ok(!room.snapshot().canSkip);
const extendedRoom = createControlRoom();extendedRoom.update(start);
extendedRoom.extend({ runId: start.runId, segmentId: frontier.id });
extendedRoom.update({ runId: start.runId, extended: true });
assert.equal(extendedRoom.snapshot().extend.state, 'applied');
extendedRoom.update({ runId: start.runId, extensionDone: true });
assert.equal(extendedRoom.snapshot().extend.state, 'completed');
assert.throws(() => extendedRoom.extend({ runId: start.runId, segmentId: china.id }), /changed/);

// Private suggestions are queued once, claimed atomically, and never become scripted dialogue.
const privateRoom = createControlRoom();privateRoom.update(start);
const whisper = (id, value = `operator-note-${id}`) => privateRoom.whisper({ runId: start.runId, requestId: id, text: value });
const claim = turnId => privateRoom.takeWhispers({ runId: start.runId, turnId }).whispers;
assert.ok(privateRoom.snapshot().canWhisper);
whisper('one');whisper('two');
const whisperRevision = privateRoom.snapshot().revision;
whisper('one');assert.equal(privateRoom.snapshot().revision, whisperRevision);
assert.throws(() => whisper('one', 'different-payload'), /already used/);
assert.throws(() => whisper('blank', '  '), /characters/);
assert.throws(() => whisper('long', 'x'.repeat(501)), /characters/);
assert.throws(() => privateRoom.whisper({ runId: 'old-run', requestId: 'old', text: 'operator-note' }), /changed/);
const firstBatch = claim(1);assert.deepEqual(firstBatch.map(w => w.id), ['one', 'two']);
whisper('three');assert.deepEqual(claim(1), firstBatch);
assert.equal(privateRoom.snapshot().whispers.find(w => w.id === 'three').state, 'queued', 'retry cannot consume newly arrived notes');
assert.deepEqual(claim(2).map(w => w.id), ['three']);
assert.throws(() => claim(1), /already passed/);
assert.deepEqual(claim(3), []);whisper('four');assert.deepEqual(claim(3), []);
assert.deepEqual(claim(4).map(w => w.id), ['four']);
for (let i = 0; i < 5; i++) whisper(`queued-${i}`);
assert.throws(() => whisper('overflow'), /At most 5/);
privateRoom.update({ runId: start.runId, phase: 'ending', activity: 'generating' });
assert.ok(!privateRoom.snapshot().canWhisper);
assert.throws(() => whisper('too-late'), /last LLM turn/);
assert.equal(claim(5).length, 5, 'notes already waiting are still included in the ending');
privateRoom.update({ runId: start.runId, status: 'completed', activity: 'completed', segment: null, card: null });
privateRoom.update({ ...start, runId: 'replacement-run' });
assert.deepEqual(privateRoom.snapshot().whispers, []);
privateRoom.whisper({ runId: 'replacement-run', requestId: 'one', text: 'operator-note' });
privateRoom.update({ runId: 'replacement-run', status: 'error', activity: 'error', error: 'test failure' });
assert.equal(privateRoom.snapshot().whispers[0].state, 'cancelled');
room.update({ runId: start.runId, segment: china, card: null, segmentCompleted: 0, accelerated: false });
assert.equal(room.snapshot().skip, null);
assert.throws(() => room.skip({ runId: start.runId, segmentId: frontier.id }), /changed/);
clock += 10_000;room.update({ runId: start.runId, heartbeat: true });
clock += 15_000;assert.equal(room.snapshot().status, 'running');
clock += 6_000;assert.equal(room.snapshot().status, 'disconnected');
assert.throws(() => room.update({ runId: start.runId, heartbeat: true }), /no longer active/);
room.update({ ...start, runId: 'new-run' });
assert.throws(() => room.skip({ runId: start.runId, segmentId: frontier.id }), /changed/);
assert.throws(() => room.update({ runId: 'new-run', completed: 1000 }), /progress/);
assert.equal(room.snapshot().completed, 0);
room.update({ runId: 'new-run', status: 'completed', activity: 'completed', segment: null, card: null });
assert.ok(!room.snapshot().canSkip);

// Use real cards and board validation, but record calls instead of synthesizing character lines.
async function exercise({ only = ['sol', 'mistral', 'qwen', 'kimi'], phase, activity = 'generating', card = 'sol',
  failGate = false, command = 'skip', skipAfterExtend = false } = {}) {
  const room = createControlRoom(), board = createBoard(script), states = [], turns = [], cues = [], sleeps = [], chatMessages = [];
  let latest, queued, requested = false;
  const inbox = createInbox();
  const request = s => {
    room[command](command === 'whisper' ? { runId: 'schedule-test', requestId: 'private-note', text: 'private-marker-for-next-turn' }
      : { runId: 'schedule-test', segmentId: s.segment.id });requested = true;
    if (skipAfterExtend) room.skip({ runId: 'schedule-test', segmentId: s.segment.id });
  };
  let thrown;
  try {
    await runShow(script, loadPersona(), {
      only, inbox, log: () => {}, sleep: async ms => sleeps.push({ segment: latest.segment.id, ms }),
      onState: async s => {
        latest = s;states.push(structuredClone(s));room.update({ ...s, runId: 'schedule-test' });
        if (!requested && s.phase === phase && s.activity === activity && s.card?.id === card) {
          request(s);
        }
      },
      getControl: async () => { const s = room.snapshot(); return { skip: s.skip, extend: s.extend }; },
      takeWhispers: async turnId => room.takeWhispers({ runId: 'schedule-test', turnId }).whispers,
      talk: async (note, opts) => {
        assert.equal(queued, undefined, 'previous turn must finish before another talk call');
        turns.push({ phase: latest.phase, segment: latest.segment?.id, note, ...opts });
        queued = opts.card || null;
        if (!requested && activity === 'talk' && latest.phase === phase && latest.card?.id === card) request(latest);
      },
      gate: async () => {
        if (failGate && queued !== undefined) return false;
        if (queued) {
          assert.equal(board.move({ action: 'arm', card: queued.id, tier: queued.tier }), null);
          assert.equal(board.move({ action: 'grab' }), null);
          assert.equal(board.move({ action: 'place' }), null);
        }
        queued = undefined;
      },
      cueOpts: { post: async m => { cues.push(latest.segment.id);chatMessages.push(m); }, sleep: async () => {} },
    });
  } catch (e) { thrown = e; }
  return { states, turns, cues, sleeps, chatMessages, room, board, requested, thrown };
}
const where = (board, id) => Object.entries(board.state().tiers).filter(([, ids]) => ids.includes(id)).map(([tier]) => tier);
for (const [phase, activity] of [['rant', 'ready'], ['rant', 'generating'], ['rant', 'playback'], ['chat', 'chat'], ['reaction', 'generating']]) {
  const run = await exercise({ phase, activity });
  assert.ifError(run.thrown);assert.ok(run.requested);
  const fast = run.turns.filter(t => t.segment === frontier.id && t.phase === 'fast');
  assert.ok(fast.length > 0);
  assert.ok(fast.every(t => t.maxSpokenLines === 1));
  for (const turn of fast) assert.equal(turn.card.tier, script.cards.find(c => c.id === turn.card.id).final_tier);
  assert.ok(run.turns.filter(t => t.segment === china.id).every(t => t.maxSpokenLines === undefined), 'next segment resumes normal speed');
  assert.ok(!run.turns.some(t => t.segment === frontier.id && t.phase === 'story'));
  for (const id of ['sol', 'mistral', 'qwen', 'kimi']) assert.deepEqual(where(run.board, id), [script.cards.find(c => c.id === id).final_tier]);
  assert.equal(run.room.snapshot().status, 'completed');
  assert.equal(run.room.snapshot().completed, 4);
  const sol = run.turns.filter(t => t.card?.id === 'sol');
  assert.equal(sol.length, phase === 'rant' && activity === 'ready' ? 1 : 2, 'a flip is completed once, not placed twice in its final tier');
}
const reaction = await exercise({ only: ['grok', 'mistral'], phase: 'reaction', card: 'grok' });
assert.ifError(reaction.thrown);
assert.ok(!reaction.turns.some(t => t.phase === 'tangent'), 'skip suppresses an unstarted tangent');
assert.equal(reaction.turns.filter(t => t.card?.id === 'grok').length, 1, 'already-final current card is not ranked again');
const tangent = await exercise({ only: ['grok', 'mistral'], phase: 'tangent', card: 'grok' });
assert.ifError(tangent.thrown);
assert.equal(tangent.turns.find(t => t.card?.id === 'mistral').maxSpokenLines, 1);
const last = await exercise({ only: ['sol'], phase: 'reaction' });
assert.ifError(last.thrown);assert.equal(last.room.snapshot().status, 'completed');
assert.equal(last.turns.filter(t => t.card?.id === 'sol').length, 2);
const lightning = await exercise({ only: ['opus', 'sol'], phase: 'fast', card: 'opus' });
assert.ifError(lightning.thrown);
assert.equal(lightning.turns.find(t => t.card?.id === 'sol').maxSpokenLines, 1);
const story = await exercise({ only: ['suno', 'siri'], phase: 'story', card: 'suno' });
assert.ifError(story.thrown);
assert.equal(story.turns.find(t => t.card?.id === 'siri').maxSpokenLines, 1);
assert.deepEqual(where(story.board, 'siri'), ['D']);
const stopped = await exercise({ failGate: true });
assert.match(stopped.thrown.message, /playback did not finish/);
assert.equal(stopped.room.snapshot().status, 'error');
assert.equal(stopped.room.snapshot().completed, 0);
assert.equal(stopped.turns.length, 1);
for (const phase of ['rant', 'chat', 'reaction']) {
  const extended = await exercise({ phase, activity: phase === 'chat' ? 'chat' : 'generating', command: 'extend' });
  assert.ifError(extended.thrown);
  const bonus = extended.turns.filter(t => t.phase === 'extend');
  assert.equal(bonus.length, 1);assert.equal(bonus[0].segment, frontier.id);
  assert.equal(bonus[0].card, undefined, 'extension cannot change the board');
  assert.ok(extended.sleeps.filter(s => s.segment === frontier.id).some(s => s.ms === EXTEND_PAUSE_MS));
  assert.ok(extended.sleeps.filter(s => s.segment === china.id).every(s => s.ms === PAUSE_MS));
  assert.equal(extended.states.find(s => s.phase === 'extend').segmentCompleted, 2, 'bonus starts after the last card completes');
  for (const id of ['sol', 'mistral', 'qwen', 'kimi']) assert.deepEqual(where(extended.board, id), [script.cards.find(c => c.id === id).final_tier]);
}
const lateExtension = await exercise({ only: ['suno'], phase: 'story', card: 'suno', command: 'extend' });
assert.ifError(lateExtension.thrown);assert.equal(lateExtension.turns.filter(t => t.phase === 'extend').length, 1);
const cancelled = await exercise({ phase: 'rant', command: 'extend', skipAfterExtend: true });
assert.ifError(cancelled.thrown);assert.ok(!cancelled.turns.some(t => t.phase === 'extend'));
for (const [phase, activity] of [['rant', 'talk'], ['rant', 'playback'], ['chat', 'chat']]) {
  const whispered = await exercise({ phase, activity, command: 'whisper' });
  assert.ifError(whispered.thrown);assert.ok(whispered.requested);
  const recipients = whispered.turns.filter(t => t.note.includes('private-marker-for-next-turn'));
  assert.equal(recipients.length, 1);assert.equal(recipients[0].phase, 'reaction');
  assert.match(recipients[0].note, /may follow, ignore, or mock/);
  assert.ok(!whispered.chatMessages.some(m => m.text.includes('private-marker-for-next-turn')));
  assert.equal(whispered.room.snapshot().whispers[0].state, 'delivered');
}
const fastWhisper = await exercise({ only: ['sol'], phase: 'rant', activity: 'playback', command: 'whisper', skipAfterExtend: true });
assert.ifError(fastWhisper.thrown);
assert.equal(fastWhisper.turns.find(t => t.note.includes('private-marker-for-next-turn')).phase, 'fast');
assert.deepEqual(where(fastWhisper.board, 'sol'), ['B']);
let fakeTime = 0;
assert.equal(await waitIdle('unused', { request: async () => ({ json: async () => ({ idle: true, pages: 0 }) }),
  sleep: async () => { fakeTime += 1000; }, now: () => fakeTime, maxMs: 1000, log: () => {} }), false,
  'no avatar page must not be treated as completed playback');

// Actual HTTP + SSE path used by both the page and the Director, on an ephemeral loopback port.
const apiRoom = createControlRoom();
const json = (res, status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
const routes = createControlRoutes({ room: apiRoom, json, readBody: async req => {
  let body = '';for await (const chunk of req) body += chunk;return JSON.parse(body);
} });
const server = createServer(async (req, res) => { if (!await routes.handle(req, res, new URL(req.url, 'http://local').pathname)) res.writeHead(404).end(); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const client = createControlClient(base, { runId: 'transport-test' });
const post = (path, body, extra = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify(body) });
let reader;
try {
  assert.equal((await fetch(base + '/control/state')).status, 200);
  await client.update({ ...start, runId: undefined }); // Client always owns the run ID.
  const events = await fetch(base + '/control/events');reader = events.body.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  assert.match(first, /transport-test/);
  const privateRequest = { runId: 'transport-test', requestId: 'http-note', text: 'operator-metadata' };
  assert.equal((await post('/control/whisper', privateRequest)).status, 200);
  assert.match(new TextDecoder().decode((await reader.read()).value), /operator-metadata/);
  assert.equal((await client.takeWhispers(1))[0].id, 'http-note');
  assert.match(new TextDecoder().decode((await reader.read()).value), /delivered/);
  assert.equal((await client.takeWhispers(1))[0].id, 'http-note');
  assert.deepEqual(await client.takeWhispers(2), []);
  assert.equal((await post('/control/whisper', { ...privateRequest, text: 'different' })).status, 409);
  assert.equal((await post('/control/extend', { runId: 'transport-test', segmentId: frontier.id })).status, 200);
  assert.match(new TextDecoder().decode((await reader.read()).value), /pending/);
  assert.equal((await client.read()).extend.segmentId, frontier.id);
  const response = await post('/control/skip', { runId: 'transport-test', segmentId: frontier.id });
  assert.equal(response.status, 200);
  assert.match(new TextDecoder().decode((await reader.read()).value), /pending/);
  assert.equal((await client.read()).skip.segmentId, frontier.id);
  assert.equal((await client.read()).extend.state, 'cancelled');
  assert.equal((await post('/control/skip', { runId: 'transport-test', segmentId: china.id })).status, 409);
  assert.equal((await post('/control/skip', {}, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await fetch(base + '/control/skip')).status, 405);
  assert.equal((await post('/control/state', { runId: 'invalid', status: 'bad' })).status, 409);
  await client.update({ ...start, accelerated: true });
  assert.equal((await client.read()).skip.state, 'applied');
  await client.update({ status: 'completed', activity: 'completed', segment: null, card: null });
  assert.equal((await fetch(base + '/control/state').then(r => r.json())).status, 'completed');
} finally {
  await client.close();if (reader) await reader.cancel();routes.close();
  await new Promise(resolve => server.close(resolve));
}
console.log('control ok: skip/extend, private whisper queue and turn delivery, final tiers, failures, HTTP and SSE');

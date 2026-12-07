// node agent/guard.check.mjs — the filter's handling of verdicts and failures, with a fake model (no network).
import assert from 'node:assert/strict';
import { createGuard, createGate } from './guard.mjs';
// GUARD=off allows everything without calling the model; the rest of the checks need it on
process.env.GUARD = 'off';
assert.equal(await createGuard({ client: {} })('x'), true);
delete process.env.GUARD;

let request;
const fake = reply => ({ beta: { messages: { create: async body => { request = body; return reply(); } } } });
const verdict = (text, stop_reason = 'end_turn') => () => ({ stop_reason, content: [{ type: 'thinking' }, { type: 'text', text }] });
const run = reply => createGuard({ client: fake(reply), log: () => {} })('hello', ['a', 'b', 'c', 'd', 'e']);

assert.equal(await run(verdict('{"allowed":true}')), true);
assert.deepEqual(JSON.parse(request.messages[0].content), { earlier: ['b', 'c', 'd', 'e'], line: 'hello' });
assert.equal(await run(verdict('{"allowed":false}')), false);
// anything unclear blocks
assert.equal(await run(verdict('{"allowed":"true"}')), false);
assert.equal(await run(verdict('yes')), false);
assert.equal(await run(verdict('{"allowed":true}', 'max_tokens')), false);
assert.equal(await run(() => ({ stop_reason: 'refusal', content: [] })), false);
assert.equal(await run(() => { throw new Error('offline'); }), false);

// Haiku rejects the fallback parameter, so it must not be sent
await run(verdict('{"allowed":true}'));
assert.equal(request.model, process.env.GUARD_MODEL || 'claude-haiku-5-5');
assert.equal('fallbacks' in request, false);
await createGuard({ client: fake(verdict('{"allowed":true}')), model: 'claude-opus-5-5' })('hello');
assert.equal(request.fallbacks, 'default');

// the gate keeps the order even when a later check finishes first, and drops blocked messages and floods
const done = {}, out = [];
const gate = createGate(m => new Promise(r => { done[m] = r; }), m => out.push(m), { max: 3, log: () => {} });
gate('a'); gate('b'); const last = gate('c'); gate('flood');
done.c(true); done.b(false); done.a(true);
await last;
assert.deepEqual(out, ['a', 'c']);
assert.equal(done.flood, undefined);

console.log('guard ok');

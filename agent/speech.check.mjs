import assert from 'node:assert/strict';
import { createSpeechQueue } from './speech.mjs';
import { createSpeechState } from '../avatar/speech-state.mjs';

const state = createSpeechState(); let n = 0;
const deliveries = [];
const request = async (url, opts) => {
  if (url.includes('/speech/state')) return { ok: true, json: async () => state.snapshot('run') };
  const body = JSON.parse(opts.body);
  deliveries.push(body); state.register(++n, { ...body.utterance, text: body.text });
  return { ok: true, json: async () => ({ id: String(n), n, ms: 10 }) };
};
const q = createSpeechQueue({ base: 'http://test', runId: 'run', guard: async text => !text.includes('blocked'), request,
  pollMs: 1, timeoutMs: 1000, linePauseMs: 300 });
q.enqueue(1, '[smug] (flat) line one'); q.enqueue(1, '[happy] line two'); q.enqueue(1, '[confused] blocked line');
let done = false;
const waiting = q.waitLine(1, 2).then(() => { done = true; });
await new Promise(r => setTimeout(r, 10));
assert.equal(deliveries.length, 2); assert.equal(done, false, 'submission is not playback');
assert.equal(deliveries[1].pause_ms, 300, 'separate logical sentences get a natural pause');
state.report(1, 'played'); await new Promise(r => setTimeout(r, 5)); assert.equal(done, false, 'line one cannot unlock line two');
state.report(2, 'played'); await waiting; assert.equal(done, true);
await assert.rejects(q.waitLine(1, 3), /blocked/);
await assert.rejects(q.waitLine(1, 4), /does not name/);
q.enqueue(2, 'failing audio');
const failed = q.waitLine(2, 1); await new Promise(r => setTimeout(r, 5)); state.report(3, 'failed');
await assert.rejects(failed, /failed/);
const blockedQueue = createSpeechQueue({ base: 'http://test', runId: 'run', guard: async () => false, request, pollMs: 1, timeoutMs: 1000 });
blockedQueue.enqueue(3, 'blocked one'); blockedQueue.enqueue(3, 'blocked two');
await blockedQueue.backpressure(); await blockedQueue.drain();
await blockedQueue.waitTurnLastStarted(3);
await blockedQueue.waitTurnFinished(3);
await assert.rejects(q.waitStarted(2, 1), /failed/);

// Final-line start is different from submission, first-line start, and final-line end.
const starts = createSpeechState(); let startN = 0;
const startQ = createSpeechQueue({ base: 'http://starts', runId: 'starts', guard: async () => true, pollMs: 1, timeoutMs: 1000,
  request: async (url, opts) => {
    if (url.includes('/speech/state')) return { ok: true, json: async () => starts.snapshot('starts') };
    const body = JSON.parse(opts.body); starts.register(++startN, body.utterance);
    return { ok: true, json: async () => ({ id: String(startN) }) };
  } });
startQ.enqueue(1, '[neutral] first line'); startQ.enqueue(1, '[smug] final line');
let finalStarted = false;
const finalGate = startQ.waitTurnLastStarted(1).then(() => { finalStarted = true; });
await new Promise(r => setTimeout(r, 8)); assert.equal(finalStarted, false, 'queued is not started');
starts.report(1, 'playing'); await new Promise(r => setTimeout(r, 5)); assert.equal(finalStarted, false, 'first line is not the last line');
starts.report(1, 'played'); starts.report(2, 'playing'); await finalGate;
assert.equal(starts.snapshot('starts').lines[1].status, 'playing', 'last-line gate does not wait for its end');
starts.report(2, 'played'); await startQ.drain();
await startQ.waitTurnFinished(1);

// A multi-clip sentence can start while its later clip is still being synthesized.
const multi = createSpeechState(); let multiN = 0, releaseSecond, secondRequested;
const secondHeld = new Promise(r => { releaseSecond = r; });
const secondArrived = new Promise(r => { secondRequested = r; });
const multiQ = createSpeechQueue({ base: 'http://multi', runId: 'multi', guard: async () => true, pollMs: 1, timeoutMs: 1000,
  request: async (url, opts) => {
    if (url.includes('/speech/state')) return { ok: true, json: async () => multi.snapshot('multi') };
    const body = JSON.parse(opts.body);
    if (body.utterance.part === 1) { secondRequested(); await secondHeld; }
    multi.register(++multiN, body.utterance);
    return { ok: true, json: async () => ({ id: String(multiN) }) };
  } });
multiQ.enqueue(1, '[neutral] This first sentence deliberately has enough words to make a separate audio clip for this protocol check. This second sentence has more words so that it stays in a second audio clip until synthesis finishes.');
await secondArrived;
multi.report(1, 'playing'); await multiQ.waitTurnLastStarted(1);
assert.equal(multiN, 1, 'starting does not await submission of later clips');
const cancelled = new AbortController();
const cancellation = assert.rejects(multiQ.waitLine(1, 1, { signal: cancelled.signal }), /cancelled fixture/);
cancelled.abort(new Error('cancelled fixture')); await cancellation;
releaseSecond();
await new Promise(r => setTimeout(r, 5));
multi.report(1, 'played'); multi.report(2, 'playing'); multi.report(2, 'played'); await multiQ.drain();
console.log('speech queue ok: actual final-line start, multipart overlap, cancellation, exact end anchors, blocked lines and failures');

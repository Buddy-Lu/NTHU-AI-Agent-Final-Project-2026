import { parseLine, steady, chunks, PAUSE } from './voice.mjs';
import { createGuard } from './guard.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const terminal = new Set(['played', 'failed', 'cancelled', 'blocked']);
const untilSubmitted = (promise, signal) => {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(value => { signal.removeEventListener('abort', abort); resolve(value); },
      error => { signal.removeEventListener('abort', abort); reject(error); });
  });
};

// The decision loop submits lines without awaiting synthesis/playback. There is one FIFO.
export function createSpeechQueue({ base, runId, guard = createGuard(), request = fetch,
  log = () => {}, timeoutMs = 180_000, pollMs = 150, now = Date.now, sleep: pause = sleep,
  record = async () => {}, linePauseMs = PAUSE.line } = {}) {
  if (!Number.isInteger(linePauseMs) || linePauseMs < 0 || linePauseMs > 2000) throw new Error('linePauseMs must be an integer from 0 to 2000');
  let tail = Promise.resolve(), failure;
  const lines = new Map(), turns = new Map();
  const post = async body => {
    const r = await request(`${base}/say`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const out = await r.json();
    if (!r.ok) throw new Error(out.error || `Speech HTTP ${r.status}`);
    await record(body, out); return out;
  };
  async function refresh() {
    const r = await request(`${base}/speech/state?runId=${encodeURIComponent(runId)}`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error('Speech state unavailable; restart the avatar server');
    const state = await r.json();
    for (const remote of state.lines) {
      const local = lines.get(remote.lineId);
      if (local && !['failed', 'blocked'].includes(local.status)) {
        // A partial line must not look complete while its later clips are being synthesized.
        if (local.status !== remote.status) log('speech_playback', { lineId: local.lineId, status: remote.status, clips: remote.clips });
        local.status = remote.status; local.clips = remote.clips;
      }
    }
    return [...lines.values()].map(({ submitted, ...line }) => line);
  }
  const api = {
    enqueue(turnId, raw) {
      const turn = turns.get(turnId) || { count: 0, effects: new Set(), spoken: [], state: { lines: 0, base: '', style: '', mood: '', swung: false } };
      turns.set(turnId, turn);
      const p = steady(parseLine(raw, turn.effects, turn.state.base), turn.state);
      if ((!p.text && !p.laugh) || turn.count >= 3) return null;
      turn.effects = p.effects;
      const index = ++turn.count, lineId = `${turnId}:${index}`;
      const line = { lineId, turnId, index, text: p.text, status: 'checking', createdAt: now(), clips: [] };
      lines.set(lineId, line);
      log('speech_generated', { lineId, text: p.text, style: p.style });
      const verdict = p.text ? guard(p.text, [...turn.spoken]) : Promise.resolve(true);
      turn.spoken.push(p.text);
      line.submitted = tail = tail.then(async () => {
        if (!await verdict) { line.status = 'blocked'; log('speech_blocked', line); return; }
        line.status = 'synthesizing';
        const pieces = chunks(p.text).filter(Boolean).map((text, i) => ({ text, style: p.style,
          cmds: i ? [] : p.cmds, pause_ms: i ? 0 : index === 1 ? PAUSE.turn : linePauseMs }));
        if (p.laugh) pieces.push({ sfx: 'laugh', cmds: [{ tool: 'avatar_express', args: { emotion: 'laugh' } },
          { tool: 'avatar_gesture', args: { gesture: 'giggle' } }], pause_ms: PAUSE.toLaugh });
        for (const [part, body] of pieces.entries()) {
          await post({ ...body, utterance: { runId, lineId, part, parts: pieces.length } });
        }
        if (line.status === 'synthesizing') line.status = 'queued';
        log('speech_submitted', { lineId, text: p.text, parts: pieces.length });
      }).catch(error => { failure = error; line.status = 'failed'; log('speech_error', { lineId, error: error.message }); throw error; });
      tail.catch(() => {});
      return index;
    },
    async snapshot() {
      if (failure) throw failure;
      const all = await refresh();
      const bad = all.find(line => ['failed', 'cancelled'].includes(line.status));
      if (bad) throw new Error(`Speech ${bad.lineId} ${bad.status}`);
      return { playing: all.filter(l => l.status === 'playing'), queued: all.filter(l => !terminal.has(l.status) && l.status !== 'playing'),
        recent: all.filter(l => terminal.has(l.status)).slice(-8) };
    },
    async waitLine(turnId, index, { signal } = {}) {
      const line = lines.get(`${turnId}:${index}`);
      if (!Number.isInteger(index) || index < 1 || !line) throw new Error(`after_line ${index} does not name a spoken line in this turn`);
      await untilSubmitted(line.submitted, signal);
      const started = now();
      while (true) {
        signal?.throwIfAborted();
        if (failure) throw failure;
        await refresh();
        if (line.status === 'played') return;
        if (terminal.has(line.status)) throw new Error(`Anchor line ${line.lineId} was ${line.status}; tool was not executed`);
        if (now() - started > timeoutMs) throw new Error(`Playback timeout for line ${line.lineId}`);
        await pause(pollMs);
      }
    },
    async waitStarted(turnId, index, { signal } = {}) {
      const line = lines.get(`${turnId}:${index}`);
      if (!Number.isInteger(index) || index < 1 || !line) throw new Error(`Line ${turnId}:${index} does not name a spoken line`);
      const started = now();
      // Do not await line.submitted: a long logical line can start its first clip
      // while its later clips are still being synthesized.
      while (true) {
        signal?.throwIfAborted();
        if (failure) throw failure;
        await refresh();
        if (['failed', 'cancelled', 'blocked'].includes(line.status)) throw new Error(`Speech ${line.lineId} was ${line.status}`);
        if (line.clips.some(c => c.startedAt != null) || ['playing', 'played'].includes(line.status)) return;
        if (now() - started > timeoutMs) throw new Error(`Playback start timeout for line ${line.lineId}; enable sound on the avatar page`);
        await pause(pollMs);
      }
    },
    async waitTurnLastStarted(turnId, options) {
      const turnLines = [...lines.values()].filter(l => l.turnId === turnId).reverse();
      for (const line of turnLines) {
        try { await api.waitStarted(turnId, line.index, options); return; }
        catch (error) { if (line.status !== 'blocked') throw error; }
      }
      // Guard-blocked lines never start. An entirely blocked/silent turn has no audio gate.
    },
    async waitTurnFinished(turnId, options) {
      for (const line of lines.values()) if (line.turnId === turnId) {
        try { await api.waitLine(turnId, line.index, options); }
        catch (error) { if (line.status !== 'blocked') throw error; }
      }
    },
    async backpressure(max = 2) {
      while (true) {
        const state = await api.snapshot();
        if (state.queued.length < max) return;
        const line = state.playing[0] || state.queued[0];
        try { await api.waitLine(line.turnId, line.index); }
        catch (error) { if (lines.get(line.lineId)?.status !== 'blocked') throw error; }
      }
    },
    async drain() {
      await tail;
      for (const line of lines.values()) if (line.status !== 'blocked') await api.waitLine(line.turnId, line.index);
    },
    check() { if (failure) throw failure; },
  };
  return api;
}

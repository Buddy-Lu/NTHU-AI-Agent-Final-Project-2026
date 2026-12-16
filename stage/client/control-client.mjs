import { randomUUID } from 'node:crypto';

export function createControlClient(base, { request = fetch, runId = randomUUID() } = {}) {
  let timer, failure;
  async function post(body, path = '/control/state') {
    const r = await request(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, runId }), signal: AbortSignal.timeout(5000) });
    if (r.status === 404) throw new Error('Control Room is unavailable; restart the avatar server with the updated code');
    const state = await r.json().catch(() => ({ error: `Control Room HTTP ${r.status}` }));
    if (!r.ok) throw new Error(state.error || `Control Room HTTP ${r.status}`);
    return state;
  }
  return {
    async update(state) {
      if (failure) throw failure;
      const result = await post(state);
      if (!timer && state.status === 'running') {
        timer = setInterval(() => post({ heartbeat: true }).catch(e => { failure = e; clearInterval(timer); }), 5000);
        timer.unref();
      }
      if (state.status && state.status !== 'running') clearInterval(timer);   // a partial update ({ chat }) must not stop the heartbeat
      return result;
    },
    async read() {
      if (failure) throw failure;
      const r = await request(`${base}/control/state`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`Control Room HTTP ${r.status}`);
      const state = await r.json();
      if (state.runId !== runId || state.status !== 'running') throw new Error('Director session is no longer active');
      return { skip: state.skip, extend: state.extend, bots: state.bots !== false };
    },
    async takeWhispers(turnId) {
      if (failure) throw failure;
      return (await post({ turnId }, '/control/whisper/take')).whispers;
    },
    async close(error) {
      clearInterval(timer);
      if (error) await post({ status: 'error', activity: 'error', phaseEndsAt: null, error: error.message.slice(0, 1000) }).catch(() => {});
    },
  };
}

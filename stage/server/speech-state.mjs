// Playback evidence for game utterances. Legacy /idle remains a separate contract.
export function createSpeechState({ now = Date.now } = {}) {
  const clips = new Map(), listeners = new Set();
  const publish = clip => { for (const listener of listeners) listener({ ...clip }); };
  return {
    has(n) { return clips.has(n); },
    register(n, { runId, lineId, part = 0, parts = 1, text = '' }) {
      const clip = { n, runId, lineId, part, parts, text, status: 'queued', queuedAt: now() };
      clips.set(n, clip); publish(clip);
      if (clips.size > 2000) for (const [key, old] of clips) {
        if (['played', 'failed', 'cancelled'].includes(old.status)) { clips.delete(key); break; }
      }
    },
    report(n, status) {
      const clip = clips.get(n);
      if (!clip || ['played', 'failed', 'cancelled'].includes(clip.status)) return;
      if (!['playing', 'played', 'failed', 'cancelled'].includes(status)) throw new Error('Invalid playback outcome');
      clip.status = status;
      clip[status === 'playing' ? 'startedAt' : 'endedAt'] = now(); publish(clip);
    },
    snapshot(runId) {
      const lines = new Map();
      for (const clip of clips.values()) if (clip.runId === runId) {
        const line = lines.get(clip.lineId) || { lineId: clip.lineId, clips: [] };
        line.clips.push({ ...clip }); lines.set(clip.lineId, line);
      }
      return { runId, lines: [...lines.values()].map(line => {
        const sorted = line.clips.sort((a, b) => a.part - b.part);
        const status = sorted.some(c => c.status === 'failed') ? 'failed'
          : sorted.some(c => c.status === 'cancelled') ? 'cancelled'
          : sorted.length === sorted[0].parts && sorted.every(c => c.status === 'played') ? 'played'
          : sorted.some(c => c.status === 'playing') ? 'playing' : 'queued';
        return { ...line, status, text: sorted.map(c => c.text).filter(Boolean).join(' ') };
      }), serverTime: now() };
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

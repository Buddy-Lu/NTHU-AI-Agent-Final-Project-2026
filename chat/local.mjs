// Chat without YouTube or Twitch: people type on http://localhost:8080/talk.html (this computer only).
// talk.html posts to the overlay's /chat with an invisible mark (U+2063) in front of the text; the show listens to
// /chat-events and takes only the marked messages, so its own bot lines and reposted YouTube/Twitch chat are skipped.
// ponytail: marker instead of a server route, so it works without restarting the server (and Colab); a route if it grows
export const MARK = '\u2063';

// Calls onMessage({ user, text }) for every message typed on talk.html. -> { close() }
export function connectLocal(base, onMessage) {
  let closed = false, abort;
  (async () => {
    while (!closed) {
      abort = new AbortController();
      try {
        const r = await fetch(`${base}/chat-events`, { signal: abort.signal });
        let buf = '';
        for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
          buf += chunk;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const event = buf.slice(0, i); buf = buf.slice(i + 2);
            const data = /^data: (.*)$/m.exec(event)?.[1];
            if (!data) continue;
            const { user, text } = JSON.parse(data);
            if (text?.startsWith(MARK) && text.slice(1).trim()) onMessage({ user, text: text.slice(1).trim() });
          }
        }
      } catch {}
      if (!closed) await new Promise(r => setTimeout(r, 2000));   // server restarted or the stream dropped: listen again
    }
  })();
  return { close() { closed = true; abort?.abort(); } };
}

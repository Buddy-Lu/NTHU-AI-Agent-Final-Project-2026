// Lets phones reach the chat page: http://<this computer's address>:8081/ opens talk.html.
// The avatar server only listens on this computer; this passes on just the chat (talk.html, POST /chat, /chat-events),
// never the console or its controls.   node stage/server/talk-proxy.mjs
import { createServer, request } from 'node:http';
import { networkInterfaces } from 'node:os';

const TARGET = Number(process.env.PORT || 8080), PORT = Number(process.env.TALK_PORT || 8081);
const allowed = (m, p) => (m === 'GET' && ['/', '/talk.html', '/chat-events'].includes(p)) || (m === 'POST' && p === '/chat');

createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (!allowed(req.method, path)) { res.writeHead(404).end('not found'); return; }
  const up = request({ host: '127.0.0.1', port: TARGET, method: req.method, path: path === '/' ? '/talk.html' : path,
    headers: { 'content-type': req.headers['content-type'] || 'application/json' } }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end('Shiori is offline'); });
  req.pipe(up);
  res.on('close', () => up.destroy());
}).listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal).map(a => a.address);
  console.log(`talk page for phones (same network): ${ips.map(ip => `http://${ip}:${PORT}/`).join('  ')}`);
});

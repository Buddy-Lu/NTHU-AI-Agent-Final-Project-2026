// Read-only Twitch chat: joins one channel anonymously (a "justinfan" nick, no account or token) and
// hands over each viewer message. It never sends chat messages.
//   node chat/twitch.mjs <channel>     show the channel's chat on the overlay (avatar server running)
import { pathToFileURL } from 'node:url';
import { postChat } from './bots.mjs';

const URL_TWITCH = 'wss://irc-ws.chat.twitch.tv:443';

// "#Some_Name" -> "some_name"; null if it cannot be a channel name
export function channelName(raw) {
  const name = String(raw ?? '').replace(/^#/, '').toLowerCase();
  return /^[a-z0-9_]{1,25}$/.test(name) ? name : null;
}

// One IRC line -> { user, text } for a viewer message, else null. Lengths fit the overlay's limits.
export function parseLine(line) {
  const m = /^(?:@\S+ )?:([a-z0-9_]+)!\S+ PRIVMSG #\S+ :(.*)$/i.exec(line);
  if (!m) return null;
  const text = m[2]
    .replace(/^\x01ACTION (.*?)\x01?$/, '$1')          // "/me waves"
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .trim().slice(0, 200).toWellFormed();
  return text ? { user: m[1].slice(0, 25), text } : null;
}

// A name in Chinese/Japanese/Korean script can't be read aloud by her English voice: she gets "someone" instead.
const UNREADABLE = /[\p{Script=Han}\p{Script=Bopomofo}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export const speakable = m => UNREADABLE.test(m.user ?? '') ? { ...m, user: 'someone' } : m;

// Keeps the newest messages until her next turn takes them; older ones are dropped when chat is busy.
// Names are made speakable here, so the prompts never see them (the overlay still shows the real name).
export function createInbox(max = 5) {
  let items = [];
  return {
    add: m => { items = [...items, speakable(m)].slice(-max); },
    take: () => items.splice(0),
  };
}

// Joins the channel and calls onMessage({ user, text }). Reconnects after a drop.
// -> { joined: resolves on the first successful join, close() }
export function connectTwitch(channel, onMessage, { Socket = WebSocket, retryMs = 2000, log = console.log } = {}) {
  const name = channelName(channel);
  if (!name) throw new Error(`not a Twitch channel name: ${channel}`);
  let socket, timer, closed = false, delay = retryMs, onJoin;
  const joined = new Promise(done => { onJoin = done; });

  const open = () => {
    const ws = socket = new Socket(URL_TWITCH);
    const send = line => ws.send(`${line}\r\n`);
    ws.addEventListener('open', () => {
      send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
      send(`JOIN #${name}`);
    });
    ws.addEventListener('message', ({ data }) => {
      for (const line of String(data).split('\r\n')) {
        if (line.startsWith('PING')) send(`PONG${line.slice(4)}`);
        else if (/^:tmi\.twitch\.tv RECONNECT/.test(line)) ws.close();
        else if (new RegExp(`^:\\S+ 366 \\S+ #${name} `).test(line)) { delay = retryMs; onJoin(); }
        else {
          const m = parseLine(line);
          if (m) onMessage(m);
        }
      }
    });
    ws.addEventListener('error', () => {});             // a close event follows
    ws.addEventListener('close', () => {
      if (closed) return;
      log(`  [twitch] disconnected, retrying in ${delay / 1000} s`);
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, 60000);
    });
  };
  open();

  return { joined, close() { closed = true; clearTimeout(timer); socket.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const channel = channelName(process.argv[2]);
  if (!channel) { console.error('usage: node chat/twitch.mjs <channel>'); process.exit(1); }
  const { joined } = connectTwitch(channel, async m => {
    console.log(`  [twitch] ${m.user}: ${m.text}`);
    await postChat(m).catch(e => console.error(`  [twitch] overlay: ${e.message}`));
  });
  await joined;
  console.log(`joined #${channel} (read-only). Ctrl+C to stop.`);
}

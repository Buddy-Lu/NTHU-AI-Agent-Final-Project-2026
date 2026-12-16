// Read-only YouTube live chat through the YouTube Data API (YOUTUBE_API_KEY in .env, a plain API key, no OAuth).
// Hands over each new viewer message as { user, text }, like chat/twitch.mjs. It never sends chat messages.
//   node chat/youtube.mjs <video url or id>     show the stream's chat on the overlay (avatar server running)
// Quota: every read costs 5 of the free 10,000 units a day; reading every 3 s is about 6,000 units an hour.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { postChat } from './bots.mjs';

try { process.loadEnvFile(join(import.meta.dirname, '..', '.env')); } catch {}

const API = 'https://www.googleapis.com/youtube/v3';
const POLL_MS = 3000;   // YouTube may ask for a longer wait (pollingIntervalMillis); never shorter than this

// "https://www.youtube.com/watch?v=ID", "https://youtu.be/ID", ".../live/ID" or a bare ID -> ID; null if none
export function videoId(raw) {
  const s = String(raw ?? '').trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = /(?:[?&]v=|youtu\.be\/|\/live\/|\/shorts\/)([\w-]{11})/.exec(s);
  return m ? m[1] : null;
}

// One API chat item -> { user, text } for a viewer message (Super Chats included), else null. Lengths fit the overlay.
export function parseItem(item) {
  const s = item?.snippet;
  const raw = s?.type === 'superChatEvent' ? s.superChatDetails?.userComment : s?.type === 'textMessageEvent' ? s.displayMessage : '';
  const text = String(raw ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 200).toWellFormed();
  const user = String(item?.authorDetails?.displayName ?? '').replace(/^@/, '').slice(0, 25);
  return text && user ? { user, text } : null;
}

// Finds the stream's chat, then calls onMessage({ user, text }) for every message written after joining.
// Waits for the stream if it has not started yet. Retries after errors; stops when the chat ends or the quota runs out.
// -> { joined: resolves once the chat is found (rejects if it stops first), close() }; onStop(error) whenever it gives up
export function connectYouTube(video, onMessage, { key = process.env.YOUTUBE_API_KEY, retryMs = 5000, log = console.log, onStop = () => {} } = {}) {
  const id = videoId(video);
  if (!id) throw new Error(`not a YouTube video url or id: ${video}`);
  if (!key) throw new Error('YOUTUBE_API_KEY is missing from .env');
  let closed = false, timer, onJoin, onFail;
  const joined = new Promise((done, fail) => { onJoin = done; onFail = fail; });
  joined.catch(() => {});   // a show that never awaits it must not crash when the chat cannot be found
  const get = async (path, params) => {
    const r = await fetch(`${API}/${path}?${new URLSearchParams({ ...params, key })}`);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error?.message || `HTTP ${r.status}`), { reason: body.error?.errors?.[0]?.reason });
    return body;
  };
  const later = (fn, ms) => { if (!closed) timer = setTimeout(fn, ms); };

  let chatId, pageToken, delay = retryMs;
  const step = async () => {
    try {
      if (!chatId) {
        const { items = [] } = await get('videos', { part: 'liveStreamingDetails', id });
        if (!items.length) throw Object.assign(new Error(`no video ${id}`), { reason: 'videoNotFound' });
        const live = items[0].liveStreamingDetails;
        if (!live) throw Object.assign(new Error(`${id} is not a live stream`), { reason: 'videoNotFound' });
        if (live.actualEndTime) throw Object.assign(new Error(`the stream ${id} has ended`), { reason: 'liveChatEnded' });
        chatId = live.activeLiveChatId;
        if (!chatId) { log(`  [youtube] ${id} is not live yet, checking again in ${retryMs / 1000} s`); return later(step, retryMs); }
      }
      const page = await get('liveChat/messages', { liveChatId: chatId, part: 'snippet,authorDetails', maxResults: 2000, ...(pageToken && { pageToken }) });
      // the first page is the chat's history: skip it, only messages written from now on count
      if (pageToken) for (const item of page.items ?? []) { const m = parseItem(item); if (m) onMessage(m); }
      else onJoin();
      pageToken = page.nextPageToken;
      delay = retryMs;
      later(step, Math.max(POLL_MS, page.pollingIntervalMillis ?? 0));
    } catch (e) {
      if (['liveChatEnded', 'liveChatDisabled', 'liveChatNotFound', 'videoNotFound', 'quotaExceeded', 'keyInvalid', 'forbidden'].includes(e.reason)) {
        log(`  [youtube] stopped: ${e.message}`);
        onFail(e);
        onStop(e);   // also after joining, e.g. the quota ran out mid-show
        return;
      }
      log(`  [youtube] ${e.message}, retrying in ${delay / 1000} s`);
      later(step, delay);
      delay = Math.min(delay * 2, 60000);
    }
  };
  step();

  return { joined, close() { closed = true; clearTimeout(timer); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = videoId(process.argv[2]);
  if (!id) { console.error('usage: node chat/youtube.mjs <video url or id>'); process.exit(1); }
  const { joined } = connectYouTube(id, async m => {
    console.log(`  [youtube] ${m.user}: ${m.text}`);
    await postChat(m).catch(e => console.error(`  [youtube] overlay: ${e.message}`));
  });
  await joined;
  console.log(`joined the chat of ${id} (read-only). Ctrl+C to stop.`);
}

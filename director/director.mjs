// Director: runs the tier list stream from the script (spec/diagrams, "Director State Machine").
//   opening -> each card: turn 1 (rant, place) -> pause (chat) -> turn 2 (reaction or story) [-> tangent] -> board -> ending
// A speaking step starts only after her last clip ended.
//   node director/director.mjs [--dry] [--cute] [--twitch <channel>] [card id ...]
//     --dry: no avatar server, no waiting (still calls the LLM)     card ids: only these cards, in show order
//     --cute: the cute personality instead of the savage one (or MODE=cute in .env)
// Needs the avatar server, with http://localhost:8080 open (click it once for sound) and board.html next to it.
// Not here yet: plan mode, skip / extend / whisper, emotion state.
import { pathToFileURL } from 'node:url';
import { talk } from '../agent/voice.mjs';
import { createGuard, createGate } from '../agent/guard.mjs';
import { runCues, chatNote, postChat } from '../chat/chat.mjs';
import { connectTwitch, createInbox, channelName } from '../chat/twitch.mjs';
import { loadPersona, checkPersona, pickStory, pickJokes, storyNote, jokeNote } from '../persona/persona.mjs';
import { loadScript, checkScript, showOrder, TIERS } from '../script/script.mjs';

export const PAUSE_MS = 5000;   // how long chat gets after she places a card

// the most spoken lines each kind of turn may use; the voice prompt's usual 4 to 9 would make the show far too long
export const LINES = { opening: 4, rant: 5, reaction: 4, story: 6, tangent: 3, fast: 2, board: 8, ending: 3 };
const limit = kind => `Keep this turn short, whatever your usual length: at most ${LINES[kind]} lines.`;

const wait = ms => new Promise(done => setTimeout(done, ms));
const lines = (...parts) => parts.filter(Boolean).join('\n');

// deps: talk(note, opts), gate() resolves when she has stopped talking, inbox (real viewers), cueOpts for runCues,
// sleep, log. Everything that touches the network comes in here, so the order of the show can be checked offline.
export async function runShow(script, persona, { only = [], talk, gate, inbox, cueOpts = {}, sleep = wait, log = console.log }) {
  const cards = showOrder(script).filter(c => !only.length || only.includes(c.id));
  const history = [];
  const turn = async (name, note, card) => {
    await gate();
    log(`\n--- ${name}`);
    await talk(note, { history, card });
  };

  await turn('opening', lines(
    'Open the stream, in this order: greet chat as they come in; explain tonight\'s game, a tier list where you rank',
    `${cards.length} AI models on a board from S (the best) down to F (garbage), you judge and chat complains;`,
    'ask chat if they are ready (and do not wait for an answer); then one jab and pull up the board.',
    'Do not rank anything yet.', limit('opening')));

  let segment, tangent;
  for (const [n, card] of cards.entries()) {
    const seg = script.segments.find(s => s.id === card.segment);
    const entering = seg !== segment && lines(`New part of the show: ${seg.name}. Your mood going in: ${seg.vibe}.`,
      seg.bits.length && `Bits to try to land during this part: ${seg.bits.join('; ')}.`);
    segment = seg;

    // lightning round: one short turn, straight onto the board, no chat
    if (card.fast) {
      await turn(`${card.name}: lightning`, lines(
        tangent && 'You just wandered off topic. Drag yourself back to the tier list first.',
        entering,
        `Lightning round: ${card.name}. One quick jab (your angle: ${card.angle}; a fact: ${card.facts[0]}) and slam it into ${card.first_tier} tier.`,
        limit('fast')), { id: card.id, tier: card.first_tier, fast: true });
      tangent = false;
      continue;
    }

    // turn 1: the rant ends with the card in its first tier; chat may bait her while she talks
    await gate();
    const note = lines(
      tangent && 'You just wandered off topic. Drag yourself back to the tier list first.',
      entering,
      `Next card: ${card.name}. Rant about it (your angle: ${card.angle}) and put it in ${card.first_tier} tier.`,
      `Facts about it (react to one, do not recite them; never read out a date, and say a number only when it is the joke): ${card.facts.join('; ')}.`,
      jokeNote(pickJokes(persona, card.tags)),
      // left to herself she almost never laughs (one laugh in four rehearsals), so every other rant asks for one
      n % 2 === 0 && 'This part needs a laugh: right after your best line, write !laugh on its own line.',
      limit('rant'));
    log(`\n--- ${card.name}: rant`);
    const [, during] = await Promise.all([
      talk(note, { history, card: { id: card.id, tier: card.first_tier } }),
      runCues(script.cues, card.id, 'rant', cueOpts),
    ]);

    // pause: only once she is quiet
    await gate();
    log(`\n--- ${card.name}: chat`);
    const [after] = await Promise.all([runCues(script.cues, card.id, 'pause', cueOpts), sleep(PAUSE_MS)]);
    const batch = [...during, ...after, ...inbox.take()];
    const bait = batch.filter(m => m.role === 'bait');
    const chat = batch.filter(m => m.role !== 'bait');

    // turn 2: answer chat, or fill the silence; a flip card is picked up again and moved
    const flips = card.final_tier !== card.first_tier;
    const story = chat.length ? null : pickStory(persona, card.tags);
    if (story) log(`  [story] ${story.title}`);
    await turn(`${card.name}: ${story ? 'story' : 'reaction'}`, lines(
      story ? storyNote(story) : chatNote(chat),
      flips ? (process.env.MODE === 'cute'
        ? `Give in with a dramatic pout and move ${card.name} to ${card.final_tier} tier, inventing a silly, petty reason.`
        : `Give in angrily and move ${card.name} to ${card.final_tier} tier, inventing an insulting reason.`)
        : !story && `${card.name} stays in ${card.first_tier} tier.`,   // after a story it would sound like an essay's forced ending
      limit(story ? 'story' : 'reaction')),
      flips ? { id: card.id, tier: card.final_tier } : undefined);

    tangent = bait.length > 0;
    if (tangent) await turn(`${card.name}: tangent`, lines(chatNote(bait), limit('tangent')));
  }

  // empty tiers are left out: reading "C tier, nothing" six times is dead air
  const board = TIERS.map(t => [t, cards.filter(c => c.final_tier === t).map(c => c.name)])
    .filter(([, names]) => names.length).map(([t, names]) => `${t}: ${names.join(', ')}`);
  await turn('final board', lines(
    tangent && 'You just wandered off topic. Drag yourself back to the tier list first.',
    'Every card is placed. Read out the final board from the top tier down, with a short jab where you feel like it. Name only these cards, in these tiers. Tiers not listed here are empty: never mention them or that they are empty.',
    ...board, limit('board')));
  await turn('ending', lines('The tier list is done. Wrap up the stream: talk your way out and say goodbye to chat your way.', limit('ending')));
  await gate();
}

// Resolves when the avatar page has played everything. Gives up after maxMs so a stuck page cannot hang the show.
export async function waitIdle(base, { maxMs = 180_000, request = fetch, sleep = wait, now = Date.now, log = console.error } = {}) {
  const start = now();
  let told = false;
  for (;;) {
    const { idle, pages } = await (await request(`${base}/idle`)).json();
    if (idle) return true;
    if (now() - start > maxMs) { log('  [director] the avatar page never finished, going on (clicked it once for sound?)'); return false; }
    if (!pages) {
      if (!told) log(`  [director] no avatar page is open: open ${base}`);
      told = true;
      await sleep(1000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const fail = message => { console.error(message); process.exit(1); };
  const flag = args.indexOf('--twitch');
  const channel = flag < 0 ? null : channelName(args.splice(flag, 2)[1]);
  if (flag >= 0 && !channel) fail('--twitch needs a channel name');
  const dry = args.includes('--dry');
  if (args.includes('--cute')) process.env.MODE = 'cute';   // the cute personality (agent/voice.mjs CUTE)
  const only = args.filter(a => a !== '--dry' && a !== '--cute');
  const script = loadScript(), persona = loadPersona();
  const problems = [...checkScript(script), ...checkPersona(persona),
    ...only.filter(id => !script.cards.some(c => c.id === id)).map(id => `unknown card ${id}`)];
  if (problems.length) fail(problems.join('\n'));

  const base = process.env.AVATAR_URL || 'http://localhost:8080';
  if (!dry) {
    const status = await fetch(`${base}/idle`).then(r => r.ok && r.json()).catch(() => null);
    if (!status) fail(`no avatar server at ${base} with /idle: start (or restart) node avatar/serve.mjs`);
    if (!status.pages) fail(`open ${base} in a browser, click it once, then run this again`);
    await fetch(`${base}/board`, { method: 'POST', body: '{"action":"reset"}' });
  }

  // real viewers: once the guard allows a message it is shown on the overlay and answered in the next pause
  const inbox = createInbox(), check = createGuard();
  const viewers = createGate(m => check(`${m.user}: ${m.text}`), async m => {
    inbox.add(m);
    console.log(`  [twitch] ${m.user}: ${m.text}`);
    if (!dry) await postChat(m).catch(e => console.error(`  [twitch] overlay: ${e.message}`));
  });
  const twitch = channel && connectTwitch(channel, viewers);

  const t0 = Date.now();
  await runShow(script, persona, {
    only, inbox,
    talk: (note, opts) => talk(note, { ...opts, dry }),
    gate: dry ? async () => {} : () => waitIdle(base),
    cueOpts: dry ? { post: async m => console.log(`  [chat] ${m.user} (${m.role}): ${m.text}`), sleep: async () => {} } : {},
    sleep: dry ? async () => {} : wait,
  });
  console.log(`\nshow over in ${Math.round((Date.now() - t0) / 1000)} s`);
  if (twitch) twitch.close();
}

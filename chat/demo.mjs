// Chat test run: for each sample card she rants, the bots chat, then she answers.
//   node chat/demo.mjs [--dry] [--script] [--twitch <channel>] [card id ...]
//     --script: use script/script.json (the 25 cards) instead of the 3 test cards
//     --dry: no avatar server needed (still calls the LLM)     --twitch: also answer that channel's chat
import { readFileSync } from 'node:fs';
import { talk } from '../agent/voice.mjs';
import { createGuard, createGate } from '../agent/guard.mjs';
import { runCues, chatNote, checkCues, postChat } from './chat.mjs';
import { connectTwitch, createInbox, channelName } from './twitch.mjs';
import { loadPersona, checkPersona, pickStory, pickJokes, storyNote, jokeNote } from '../persona/persona.mjs';
import { loadScript, checkScript, showOrder } from '../script/script.mjs';

const args = process.argv.slice(2);
const flag = args.indexOf('--twitch');
const channel = flag < 0 ? null : channelName(args.splice(flag, 2)[1]);
if (flag >= 0 && !channel) { console.error('--twitch needs a channel name'); process.exit(1); }
const dry = args.includes('--dry');
const full = args.includes('--script');   // the real 25-card script instead of the 3 test cards
const only = args.filter(a => a !== '--dry' && a !== '--script');
const script = full ? loadScript() : JSON.parse(readFileSync(new URL('./sample.json', import.meta.url), 'utf8'));
const cards = full ? showOrder(script) : script.cards, { cues } = script;
const persona = loadPersona();
const problems = [...full ? checkScript(script) : checkCues(cues, cards.map(c => c.id)), ...checkPersona(persona)];
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }

// dry: print the chat instead of posting it, without the real delays
const show = m => console.log(`  [chat] ${m.user} (${m.role}): ${m.text}`);
const opts = dry ? { post: async m => show(m), sleep: async () => {} } : {};

// real viewers: once the guard allows a message it is shown on the overlay and answered in the next pause
const inbox = createInbox();
const check = createGuard();
const gate = createGate(m => check(`${m.user}: ${m.text}`), async m => {
  inbox.add(m);
  if (dry) return console.log(`  [twitch] ${m.user}: ${m.text}`);
  await postChat(m).catch(e => console.error(`  [twitch] overlay: ${e.message}`));
});
const twitch = channel && connectTwitch(channel, gate);
if (twitch) {
  const ok = await Promise.race([twitch.joined.then(() => true), new Promise(r => setTimeout(r, 10000, false).unref())]);
  console.log(ok ? `joined Twitch #${channel} (read-only)` : `could not join #${channel} yet; going on with the bots`);
}

// start from an empty tier board
if (!dry) await fetch(`${process.env.AVATAR_URL || 'http://localhost:8080'}/board`, { method: 'POST', body: '{"action":"reset"}' })
  .then(r => r.ok || console.error(`  board reset: ${r.status} (restart the avatar server?)`));

const history = [];
for (const card of cards.filter(c => !only.length || only.includes(c.id))) {
  console.log(`\n### ${card.name}`);
  const [, rant] = await Promise.all([
    talk([`Next card on your AI tier list: ${card.name}. Rant about it (your angle: ${card.angle}) and put it in ${card.first_tier} tier.`,
      card.facts && `Facts about it (react to one, do not recite them): ${card.facts.join('; ')}.`,
      jokeNote(pickJokes(persona, card.tags))].filter(Boolean).join('\n'), { dry, history, card: { id: card.id, tier: card.first_tier } }),
    runCues(cues, card.id, 'rant', opts),
  ]);
  const cued = await runCues(cues, card.id, 'pause', opts);
  const batch = [...rant, ...cued, ...inbox.take()];
  const move = card.final_tier === card.first_tier ? `The card stays in ${card.first_tier}.`
    : `Give in angrily and move it to ${card.final_tier} tier, inventing an insulting reason.`;
  // quiet chat: tell one of her stories instead of answering
  const story = batch.length ? null : pickStory(persona, card.tags);
  if (story) console.log(`  [story] ${story.title}`);
  // only a flip puts the card back in her hands
  const flip = card.final_tier === card.first_tier ? undefined : { id: card.id, tier: card.final_tier };
  await talk(`${story ? storyNote(story) : chatNote(batch)}\n${move}`, { dry, history, card: flip });
}
if (twitch) twitch.close();

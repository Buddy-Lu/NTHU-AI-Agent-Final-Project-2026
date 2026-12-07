// node director/director.check.mjs — the order of the show, with a fake voice and no waiting (no network).
import assert from 'node:assert/strict';
import { runShow, waitIdle, PAUSE_MS } from './director.mjs';
import { createInbox } from '../chat/twitch.mjs';
import { loadPersona } from '../persona/persona.mjs';
import { loadScript } from '../script/script.mjs';
import { createEmotion } from './emotion.mjs';

async function show(only, emotion) {
  const events = [], turns = [];
  await runShow(loadScript(), loadPersona(), {
    only, emotion,
    inbox: createInbox(),
    talk: async (note, { history, card }) => { turns.push({ note, card, history }); events.push('talk'); },
    gate: async () => events.push('gate'),
    cueOpts: { post: async m => events.push(m.role), sleep: async () => {} },
    sleep: async ms => events.push(`sleep ${ms}`),
    log: () => {},
  });
  return { events, turns };
}

// a flip card with bots: opening, rant, reaction, final board, ending
const siri = await show(['siri']);
assert.equal(siri.turns.length, 5);
assert.deepEqual(siri.turns.map(t => t.card?.tier), [undefined, 'F', 'D', undefined, undefined]);
assert.match(siri.turns[1].note, /New part of the show: Makers/);
assert.match(siri.turns[2].note, /siri sets timers/);
assert.match(siri.turns[2].note, /move Siri \(iOS 27\) to D tier/);
assert.match(siri.turns[3].note, /D: Siri \(iOS 27\)/);
assert.ok(siri.turns.every(t => t.history === siri.turns[0].history), 'one memory for the whole show');
// The first turn waits for any existing audio; each turn then drains before continuing.
assert.deepEqual(siri.events, ['gate', 'talk', 'gate', 'talk', 'gate', `sleep ${PAUSE_MS}`, 'backseater', 'troll',
  'talk', 'gate', 'talk', 'gate', 'talk', 'gate']);

// a quiet card tells a story
const suno = await show(['suno']);
assert.match(suno.turns[2].note, /reminds you of a memory of yours: "The song stuck in the elevator"/);
assert.doesNotMatch(suno.turns[2].note, /stays in|has gone silent/);
assert.equal(suno.turns[2].card, undefined);

// bait: answered in its own tangent turn, not in the reaction; the next card steers back
const two = await show(['mistral', 'grok']);
const [rant, reaction, tangent, next] = two.turns.slice(1);
assert.match(rant.note, /Grok/);
assert.doesNotMatch(reaction.note, /cereal/);
assert.match(tangent.note, /cereal/);
assert.match(next.note, /Drag yourself back[\s\S]*Mistral/);

// a fast card is one short turn: no chat, no pause, and the card is still placed
const quick = await show(['opus']);
assert.equal(quick.turns.length, 4);
assert.deepEqual(quick.turns[1].card, { id: 'opus', tier: 'A', fast: true });
assert.match(quick.turns[1].note, /Lightning round[\s\S]*at most 2 lines/);
assert.deepEqual(quick.events, ['gate', 'talk', 'gate', 'talk', 'gate', 'talk', 'gate', 'talk', 'gate']);
assert.ok(siri.turns.every(t => /at most \d lines/.test(t.note)), 'every turn has a length limit');

// the whole script: every card is held once, flip cards twice, and the final board is the script's
const all = await show([]);
const script = loadScript();
assert.equal(all.turns.filter(t => t.card).length, 25 + script.cards.filter(c => c.first_tier !== c.final_tier).length);
assert.match(all.turns.at(-2).note, /S: Shiori\n/);

// waitIdle: waits for the page, and gives up on a stuck one
let n = 0, clock = 0;
const reply = body => ({ json: async () => body });
assert.equal(await waitIdle('x', { request: async () => reply({ idle: ++n === 3, pages: 1 }), log: () => {} }), true);
assert.equal(n, 3);
assert.equal(await waitIdle('x', { request: async () => reply({ idle: false, pages: 0 }), sleep: async () => { clock += 1000; },
  now: () => clock, maxMs: 3000, log: () => {} }), false);

console.log('director ok');

// emotion state: every turn gets her mood; bot roles and a flip move the meters; no emotion, no mood line
const emotion = createEmotion({ chaos: 0 });
const moody = await show(['siri'], emotion);
assert.ok(moody.turns.every(t => /Your mood right now: [A-Z]+ \d+\/100/.test(t.note)), 'every turn carries her mood');
assert.ok(emotion.meters().angry > 30 + 10, 'a backseater and a flip left her angrier than her baseline');
assert.doesNotMatch(siri.turns[0].note, /Your mood right now/);

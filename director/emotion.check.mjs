// node director/emotion.check.mjs — the emotion meters: events, decay, boredom, spikes, nudges and outputs. No network.
import assert from 'node:assert/strict';
import { EMOTIONS, EFFECTS } from '../avatar/catalog.mjs';
import { BOTS } from '../chat/chat.mjs';
import { createEmotion, BASELINE, METERS, EVENTS, LOOK, SPIKE, HISTORY_S } from './emotion.mjs';

const calm = () => createEmotion({ chaos: 0, random: () => 0 });
const run = (e, seconds) => { for (let i = 0; i < seconds; i++) e.tick(); };

// at rest
let e = calm();
assert.deepEqual(e.meters(), BASELINE);
assert.deepEqual(e.mood(), { name: 'happy', level: 40 });

// events: every bot role in the chat has one; unknown names change nothing
for (const role of Object.keys(BOTS)) assert.ok(EVENTS[role], `no event for chat role ${role}`);
e.event('flip');
assert.equal(e.meters().angry, 60);
assert.equal(e.mood().name, 'angry');
e.event('bait');
assert.equal(e.meters().unhinged, 45);
assert.equal(e.meters().bored, 0);   // 15 - 20, held at 0
assert.equal(e.event(undefined), false);
assert.equal(e.event('toString'), false);
e = calm(); e.placed('S'); e.placed('F'); e.placed('B');
assert.deepEqual(e.meters(), { ...BASELINE, happy: 50, unhinged: 45 });
for (let i = 0; i < 20; i++) e.event('spoiler');
assert.equal(e.meters().angry, 100);

// decay: 2% of the way back each second, from above and below
e = calm(); e.nudge('angry', 1); e.nudge('happy', -1); e.tick();
assert.equal(e.meters().angry, 50 - 0.4);
assert.equal(e.meters().happy, 20 + 0.4);
run(e, 600);
for (const m of METERS) assert.ok(Math.abs(e.meters()[m] - BASELINE[m]) < 0.01, m);

// boredom builds only while a segment runs, becomes her mood, and a new segment resets it
e = calm(); run(e, 120);
assert.equal(e.meters().bored, 15);
e.startSegment(); run(e, 120);
assert.equal(e.mood().name, 'bored');
assert.ok(e.meters().bored <= 50);
e.startSegment();
assert.equal(e.meters().bored, 15);
e.endSegment(); e.tick();
assert.equal(e.meters().bored, 15);

// spikes: none at chaos 0; the dial sets how often and how hard
e = createEmotion({ chaos: 0, random: () => 0 });
assert.equal(e.tick(), null);
const seq = values => { let i = 0; return () => values[i++]; };
e = createEmotion({ chaos: 100, random: seq([0, 0.25, 0.999]) });
assert.deepEqual(e.tick(), { meter: 'angry', amount: SPIKE.max });
assert.equal(e.meters().angry, 90);
e = createEmotion({ chaos: 10, random: seq([0, 0.25, 0.999]) });
assert.deepEqual(e.tick(), { meter: 'angry', amount: 33 });
e = createEmotion({ chaos: 50, random: () => SPIKE.perSecond * 0.51 });
assert.equal(e.tick(), null);

// steering
e = calm();
e.setChaos(250); assert.equal(e.chaos(), 100);
e.setChaos(-1); assert.equal(e.chaos(), 0);
assert.throws(() => e.setChaos(NaN), /chaos/);
assert.throws(() => e.nudge('hungry', 1), /unknown meter/);
assert.throws(() => e.nudge('angry', 5), /direction/);

// history: the last 60 seconds, as copies
e = calm(); run(e, HISTORY_S + 5);
assert.equal(e.history().length, HISTORY_S);
e.history()[0].happy = 999; e.meters().happy = 999;
assert.equal(e.history()[0].happy, 40);
assert.equal(e.meters().happy, 40);

// outputs: every mood has a face the avatar knows
assert.deepEqual(Object.keys(LOOK), METERS);
for (const l of Object.values(LOOK)) {
  for (const face of [l.face, l.strong].filter(Boolean)) assert.ok(EMOTIONS[face], face);
  if (l.effect) assert.ok(EFFECTS[l.effect], l.effect);
}
e = calm(); e.nudge('angry', 1); e.nudge('angry', 1); e.nudge('unhinged', 1);
assert.equal(e.prompt(), 'Your mood right now: ANGRY 70/100, with some UNHINGED (55/100) underneath.');
assert.deepEqual(e.look(), { face: 'angry', effect: undefined });
assert.equal(e.style(), 'loud, shouting');
e = calm(); e.nudge('scared', 1); e.nudge('scared', 1);
assert.equal(e.look().face, 'scared');
e.nudge('scared', 1);
assert.equal(e.look().face, 'panic');   // 70 and up
e = calm(); e.nudge('unhinged', 1);
assert.deepEqual(e.look(), { face: 'teasing', effect: 'dizzy_eyes' });

console.log('emotion check ok');

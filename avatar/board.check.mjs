// node avatar/board.check.mjs — tier board moves (no network).
import assert from 'node:assert/strict';
import { createBoard, playMoves } from './board.mjs';
import { loadScript, showOrder, TIERS } from '../script/script.mjs';

const script = loadScript();
const board = createBoard(script);
const where = id => TIERS.filter(t => board.state().tiers[t].includes(id));

assert.equal(board.state().cards.length, 25);
assert.match(board.move({ action: 'place' }), /no card is armed/);
assert.match(board.move({ action: 'fling' }), /action must be/);
assert.match(board.move({ action: 'arm', card: 'nope', tier: 'A' }), /unknown card/);
assert.match(board.move({ action: 'arm', card: 'haiku', tier: 'F' }), /not scripted/);
assert.match(board.move(), /action must be/);

// hovering is free, placing always lands in the armed tier
assert.equal(board.move({ action: 'arm', card: 'haiku', tier: 'C' }), null);
assert.equal(board.move({ action: 'grab' }), null);
assert.equal(board.state().held, 'haiku');
assert.equal(board.move({ action: 'hover', tier: 'F' }), null);
assert.equal(board.state().over, 'F');
assert.match(board.move({ action: 'hover', tier: 'Z' }), /unknown tier/);
assert.equal(board.move({ action: 'place', tier: 'F' }), null);
assert.deepEqual(where('haiku'), ['C']);
assert.equal(board.state().held, null);
assert.match(board.move({ action: 'grab' }), /no card is armed/);

// a flip moves the card; it is never in two tiers
board.move({ action: 'arm', card: 'haiku', tier: 'A' });
board.move({ action: 'place' });
assert.deepEqual(where('haiku'), ['A']);

// state() is a copy
board.state().tiers.A.push('x');
assert.equal(board.state().tiers.A.length, 1);

// playing the script ends with the scripted board
assert.equal(board.move({ action: 'reset' }), null);
for (const c of showOrder(script)) for (const tier of [c.first_tier, c.final_tier]) {
  assert.equal(board.move({ action: 'arm', card: c.id, tier }), null);
  board.move({ action: 'place' });
}
for (const c of script.cards) assert.deepEqual(where(c.id), [c.final_tier]);

// moves that come with a clip are spread over it, in order
board.move({ action: 'reset' });
const waits = [], seen = [];
await playMoves(board, [{ action: 'arm', card: 'grok', tier: 'D' }, { action: 'hover', tier: 'S' }, { action: 'place' }], 3000,
  () => seen.push(board.state().over ?? board.state().tiers.D.length), async t => waits.push(t));
assert.deepEqual(waits, [1000, 1000]);
assert.deepEqual(seen, [0, 'S', 1]);

console.log('board ok');

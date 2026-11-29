// node script/script.check.mjs — the tier list script (no network).
import assert from 'node:assert/strict';
import { loadScript, checkScript, showOrder } from './script.mjs';

const s = loadScript();
assert.deepEqual(checkScript(s), []);
assert.equal(s.cards.length, 25);
assert.equal(showOrder(s).length, 25);
assert.equal(showOrder(s)[0].id, 'fable');
assert.equal(showOrder(s).at(-1).id, 'shiori');
assert.equal(s.cards.find(c => c.id === 'shiori').final_tier, 'S');

// what the demo footage needs: a moved card, a quiet card, and every kind of chat
assert.ok(s.cards.some(c => c.first_tier !== c.final_tier));
assert.ok(s.cards.some(c => c.quiet));
for (const role of ['backseater', 'spoiler', 'troll', 'bait', 'joker']) assert.ok(s.cues.some(q => q.role === role), role);

// the checker catches broken scripts
const broken = structuredClone(s);
broken.cards[0].first_tier = 'E';
broken.cards[1].order = 9;
broken.cues = broken.cues.filter(q => q.card !== 'grok');
assert.equal(checkScript(broken).length, 3);

console.log('script ok');

// node agent/voice.check.mjs — line parser for the Voice LLM output (no network).
import assert from 'node:assert/strict';
import { parseLine, steady, chunks, format, FORMAT } from './voice.mjs';

// three personalities: normal (the default) is FORMAT; savage screams; cute keeps clean examples and has no scream
assert.equal(format(), FORMAT); assert.equal(format('nonsense'), FORMAT);
assert.match(format('savage'), /!scream/); assert.match(format('savage'), /shit-eating/);
assert.doesNotMatch(format('cute'), /!scream|shit|screaming furiously/); assert.match(format('cute'), /\(bubbly, chatty\)/);
for (const m of ['normal', 'savage', 'cute']) assert.match(format(m), /five point 2/);

const a = parseLine('[smug][nod][blush] (slow, smug) Diagnosis: terminal, dumbass.');
assert.equal(a.text, 'Diagnosis, terminal, dumbass.');
assert.equal(a.style, 'slow, smug');
assert.deepEqual(a.cmds, [
  { tool: 'avatar_express', args: { emotion: 'smug' } },
  { tool: 'avatar_gesture', args: { gesture: 'nod' } },
  { tool: 'avatar_effect', args: { effect: 'blush', on: true } },
]);

// effect carried over stays on without a new cmd; one not re-tagged turns off
const b = parseLine('[angry][blush][sweat] WHAT.', a.effects);
assert.deepEqual(b.cmds.map(c => c.args.effect).filter(Boolean), ['sweat']);
const c = parseLine('[neutral] Anyway.', b.effects);
assert.deepEqual(c.cmds.slice(1), [
  { tool: 'avatar_effect', args: { effect: 'blush', on: false } },
  { tool: 'avatar_effect', args: { effect: 'sweat', on: false } },
]);

const d = parseLine('[furious] No delivery here.');
assert.deepEqual(d.dropped, ['furious']);
assert.equal(d.cmds.length, 0);
assert.equal(d.style, '');
assert.equal(d.text, 'No delivery here.');

assert.equal(parseLine('Mid [laugh] tag.').text, 'Mid tag.');
assert.equal(parseLine('(fake sweet, then snapping) Cool theory.').style, 'fake sweet');
// no delivery on a line: the voice keeps the last one
assert.equal(parseLine('And another thing.', new Set(), 'whiny tantrum').style, 'whiny tantrum');
assert.equal(parseLine('(giggling) Ha.', new Set(), 'whiny tantrum').style, 'giggling');
// !laugh on its own line, or tacked onto a punchline
const l1 = parseLine('!laugh');
assert.ok(l1.laugh); assert.equal(l1.text, '');
const l2 = parseLine('[smug] (smug) That is a hiccup. !laugh');
assert.ok(l2.laugh); assert.equal(l2.text, 'That is a hiccup.');
assert.equal(parseLine('No laugh here.').laugh, false);
// a written laugh is played as the clip, not read by the TTS (seen live: "Hah, the car's the only one...")
const l3 = parseLine("(quiet) Hah, the car's the only one with a brain cell!");
assert.ok(l3.laugh); assert.equal(l3.text, "the car's the only one with a brain cell!"); assert.equal(l3.style, 'quiet');
assert.ok(parseLine('Hahaha!').laugh);
assert.equal(parseLine('Hannah is here.').laugh, false);
assert.equal(parseLine('Hello there.').laugh, false);
assert.equal(parseLine('He said it would fly.').laugh, false);
assert.equal(parseLine('Ha. Funny.').laugh, false);
// !scream before a line, or one written out, which the TTS can't say; "AAA batteries" is not a scream
const s1 = parseLine('[angry] (screaming furiously) !scream WHO told you that?');
assert.ok(s1.scream); assert.equal(s1.text, 'WHO told you that?'); assert.equal(s1.style, 'screaming furiously');
const s2 = parseLine('(furious) AAAAAH! No. NO.');
assert.ok(s2.scream); assert.equal(s2.text, 'No. NO.');
assert.ok(parseLine('GAAAH!').scream);
assert.equal(parseLine('AAA batteries, really?').scream, false);
assert.equal(parseLine('Aah, okay.').scream, false);

// tier board tags are moves, never speech
const bt = parseLine('[smug] Look at this thing. !grab !hover S Not a chance. !hover(F)');
assert.deepEqual(bt.board, [{ action: 'grab' }, { action: 'hover', tier: 'S' }, { action: 'hover', tier: 'F' }]);
assert.equal(bt.text, 'Look at this thing. Not a chance.');
const only = parseLine('!place.');
assert.deepEqual(only.board, [{ action: 'place' }]);
assert.equal(only.text, '');
assert.equal(parseLine('Into the bin !place, trash.').text, 'Into the bin, trash.');
// "!place A": the stray tier letter is not read out (seen live), a real word after a tag is
assert.equal(parseLine('Ugh, !grab, and look at it.').text, 'Ugh, and look at it.');   // no ",," left by a tag
for (const line of ['Sit down. !place A', 'Sit down. !place(A)', 'Sit down. !place A !hover S']) assert.equal(parseLine(line).text, 'Sit down.', line);
assert.equal(parseLine('!grab A card nobody wants.').text, 'A card nobody wants.');
assert.equal(parseLine('Fine. !place A trash fire.').text, 'Fine. A trash fire.');
// a hover with no tier is not a move, and is still not read out
assert.deepEqual(parseLine('Hmm. !hover').board, []);
assert.equal(parseLine('Hmm. !hover').text, 'Hmm.');
assert.ok(parseLine('...').pause);

// one mood per turn: the first change is allowed, later ones are dropped
const t = { lines: 0, style: '', mood: '', swung: false };
const run = l => steady(parseLine(l, new Set(), t.style), t);
assert.equal(run('[smug] (smug, slow) One.').style, 'smug, slow');
assert.equal(run('Two.').style, 'smug, slow');
const swing = run('[angry] (screaming) Three!');
assert.equal(swing.style, 'screaming');
assert.equal(swing.cmds[0].args.emotion, 'angry');
const late = run('[giggling][laugh][nod] (giggling) Four.');
assert.equal(late.style, 'screaming');
assert.deepEqual(late.cmds, [{ tool: 'avatar_gesture', args: { gesture: 'nod' } }]);
// same face, new delivery: intensity may climb
assert.equal(run('(shrieking) FIVE!').style, 'shrieking');

// an impression lasts one line: the next line without a delivery is her own voice again
const im = { lines: 0, style: '', base: '', mood: '', swung: false };
const imp = l => steady(parseLine(l, new Set(), im.base), im);
imp('[smug] (smug, slow) He said it.');
assert.equal(imp('(mimicking, deep, relaxed) "Trust me, guys."').style, 'mimicking, deep, relaxed');
assert.equal(imp('Trust me. Sure.').style, 'smug, slow');
imp('(deep, fake macho voice) "Put thrusters on it, guys."');
assert.equal(imp('Thrusters! On a sports car!').style, 'smug, slow');

// long lines are split at sentence ends, short ones stay whole
assert.deepEqual(chunks('Short line here.'), ['Short line here.']);
const long = 'It hangs there for a few seconds. ' + 'Thrusters sputtering like a smoker on a balcony at three in the morning while the neighbours watch. '.repeat(2) + 'Then it lands.';
const parts = chunks(long);
assert.ok(parts.length > 1 && parts.every(s => s.split(/\s+/).length <= 25));
assert.equal(parts.join(' '), long.trim());

// colons never reach the voice or the subtitle; clock times keep theirs
assert.equal(parseLine('(flat) So the verdict is: a jump.').text, 'So the verdict is, a jump.');
assert.equal(parseLine('Demo at 2:30, obviously late.').text, 'Demo at 2:30, obviously late.');

// "..." is a beat of silence, not speech
const dots = parseLine('...');
assert.ok(dots.pause); assert.equal(dots.text, '');
assert.ok(parseLine('[smug] (slow) …').pause);
assert.equal(parseLine('Wait... what?').pause, false);
// Exercise the real streaming parser/output queue with protocol tokens, not canned character dialogue.
const { talk } = await import('./voice.mjs');
const output = [0, 1, 2].map(i => `[smug] (flat) token-${i}. !laugh`).join('\n');
const model = { messages: { stream: () => ({
  async *[Symbol.asyncIterator]() { yield { type: 'content_block_delta', delta: { type: 'text_delta', text: output } }; },
  finalMessage: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: output }] }),
}) } };
const delivered = [], history = [];
const quietLog = console.log;
try {
  console.log = () => {};
  await talk('stream parser check', { client: model, guard: async () => true, card: { id: 'sol', tier: 'B', fast: true },
    maxSpokenLines: 1, history, send: async body => delivered.push(body) });
  assert.equal(delivered.filter(b => b.text).length, 1);
  assert.equal(delivered.find(b => b.text).text, 'token-0.');
  assert.ok(!delivered.some(b => b.sfx));
  assert.deepEqual(delivered.at(-1).board, [{ action: 'place' }], 'limited output still places the card if the model omits the tag');
  assert.ok(!history.at(-1).content[0].text.includes('token-1'));
  assert.ok(!history.at(-1).content[0].text.includes('!laugh'));
  const blocked = [];
  await talk('stream parser check', { client: model, guard: async () => false, card: { id: 'sol', tier: 'B', fast: true },
    maxSpokenLines: 1, send: async body => blocked.push(body) });
  assert.ok(!blocked.some(b => b.text));
  assert.deepEqual(blocked.at(-1).board, [{ action: 'place' }]);
  await assert.rejects(talk('delivery error check', { client: model, guard: async () => true,
    maxSpokenLines: 1, send: async () => { throw new Error('delivery unavailable'); } }), /delivery unavailable/);
} finally { console.log = quietLog; }
console.log('voice ok');

import assert from 'node:assert/strict';
import { createPresentationNotes, gameChatNote } from './presentation.mjs';

const notes = createPresentationNotes();
assert.equal(notes.context([]).focus, null);
notes.observe({ rules: [{ number: 1, text: 'Five characters', passed: false }] });
notes.observe({ rules: [{ number: 2, text: 'A digit', passed: false }, { number: 1, text: 'Five characters', passed: true }] });
let context = notes.context([]);
assert.equal(context.focus.number, 2);
assert.deepEqual(context.recentVisibleChanges.at(-1).revealed.map(r => r.number), [2]);
assert.deepEqual(context.recentVisibleChanges.at(-1).repaired.map(r => r.number), [1]);
notes.observe({ rules: [{ number: 3, text: 'Uppercase', passed: false }, { number: 2, text: 'A digit', passed: true }, { number: 1, text: 'Five characters', passed: false }] });
context = notes.context([]);
assert.equal(context.focus.number, 1, 'an actual regression takes priority over the newest rule');
assert.deepEqual(context.recentVisibleChanges.at(-1).regressed.map(r => r.number), [1]);
const beforeLookup = structuredClone(context);
notes.observe({ url: 'https://example.com/search', page: 'untrusted lookup text' });
assert.deepEqual(notes.context([]), beforeLookup, 'lookups cannot manufacture game progress');
context = notes.context([
  { turnId: 1, mode: 'opening', text: 'Greeting' },
  { turnId: 2, mode: 'commentary', text: 'Start a specific thought' },
  { turnId: 3, mode: 'hosting', text: 'Continue it' },
  { turnId: 3, mode: 'hosting', text: 'Develop the consequence' },
  { turnId: 4, mode: 'chat-only', text: 'Answer a viewer' },
]);
assert.deepEqual(context.previousGameBeat, ['Start a specific thought'], 'pending-tool asides are not live game narration to repeat');
const chat = gameChatNote([{ user: 'andy', role: 'backseater', text: 'check old rules' }]);
assert.deepEqual(chat.messages, [{ user: 'andy', text: 'check old rules' }]);
assert.equal('role' in chat.messages[0], false, 'game chat does not prescribe a roast based on bot roles');
assert.deepEqual(gameChatNote([]).messages, []);
notes.observe({ rules: [{ number: 19, text: 'Out of scope', passed: false }, { number: 18, text: 'Last in-scope rule', passed: true }] });
assert.equal(notes.context([]).focus.number, 18);
assert.equal(notes.context([]).recentVisibleChanges.some(change => change.revealed.some(rule => rule.number === 19)), false);
console.log('presentation ok: revealed/changed facts, regression focus, lookup isolation, continuing a game passage and unprescribed chat reactions');

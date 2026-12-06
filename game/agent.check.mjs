import assert from 'node:assert/strict';
import { runGameAgent, GAME_TOOLS } from './agent.mjs';
import { GAME_URL } from './browser.mjs';

assert.deepEqual(GAME_TOOLS.map(t => t.name), ['browser', 'vision']);
for (const tool of GAME_TOOLS) assert.equal(tool.input_schema.required.includes('after_line'), false);
const text = value => ({ type: 'text', text: value });
let callId = 0;
const tool = (input, name = 'browser') => ({ type: 'tool_use', id: `call${++callId}`, name, input });
const edit = anchor => ({ ...(anchor === undefined ? {} : { after_line: anchor }), actions: [{ op: 'type', text: 'fixture' }] });
const opening = [text('[happy] Welcome minions\n[smug] The password form has attachment issues\n')];
const ending = [text('[happy] All eighteen done goodbye\n')];
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

async function exercise(turns, options = {}) {
  const { blockLine, failAction = false, completeOn = 1, controls = {}, refusalAt, refusalDetails,
    onRequest = () => {}, onFinal = () => {}, onExecute = async () => {}, onWaitLine = async () => {},
    onLastStart = async () => {}, onIdle = async () => {}, onStream = async () => {}, onTurnFinished,
    signal, now = Date.now, hostingDelayMs } = options;
  const events = [], requests = [], logs = [], spoken = [], chat = [];
  const initial = { url: GAME_URL, password: '', rules: [], dead: false };
  const passed = { ...initial, password: 'fixture', rules: Array.from({ length: 18 }, (_, i) => ({ number: i + 1, passed: true })) };
  let moves = 0, requestNumber = 0, previousMain;
  const browser = {
    lastGameObservation: initial,
    async execute(input) {
      if (input.actions[0].op === 'navigate') return initial;
      events.push('execute');
      await onExecute({ events, chat, spoken, input, browser: this, initial, passed });
      if (failAction) throw new Error('Browser rejected the edit');
      if (++moves >= completeOn) this.lastGameObservation = passed;
      events.push('execute_done'); return this.lastGameObservation;
    },
  };
  const markPlayed = line => {
    if (['queued', 'playing'].includes(line.status)) {
      line.status = 'played'; line.clips = [{ startedAt: Date.now() - 1, endedAt: Date.now() }]; events.push(`played:${line.lineId}`);
    }
  };
  const speech = {
    check() {},
    async snapshot() { return { playing: spoken.filter(l => l.status === 'playing'), queued: spoken.filter(l => l.status === 'queued'), recent: spoken.filter(l => ['played', 'blocked'].includes(l.status)).slice(-8) }; },
    enqueue(turnId, raw) {
      const index = spoken.filter(l => l.turnId === turnId).length + 1, lineId = `${turnId}:${index}`;
      events.push(`line:${lineId}`);
      spoken.push({ turnId, index, lineId, raw, status: blockLine === lineId ? 'blocked' : 'queued', clips: [] }); return index;
    },
    async waitLine(turn, index) {
      const id = `${turn}:${index}`; events.push(`anchor:${id}`);
      const target = spoken.find(l => l.lineId === id); assert.ok(target);
      await onWaitLine({ turn, index, events, chat });
      if (target.status === 'blocked') throw new Error(`Anchor ${id} was blocked`);
      for (const line of spoken.slice(0, spoken.indexOf(target) + 1)) markPlayed(line);
    },
    async waitTurnLastStarted(turn) {
      await onLastStart({ turn, events, spoken });
      const lines = spoken.filter(l => l.turnId === turn && l.status !== 'blocked');
      const last = lines.at(-1); if (!last) return;
      for (const line of spoken.slice(0, spoken.indexOf(last))) markPlayed(line);
      if (last.status === 'queued') { last.status = 'playing'; last.clips = [{ startedAt: Date.now() }]; events.push(`started:${last.lineId}`); }
    },
    async waitTurnFinished(turn) {
      if (onTurnFinished) await onTurnFinished({ turn, events, spoken });
      else await new Promise(r => setTimeout(r, 2));
      for (const line of spoken.filter(l => l.turnId === turn)) markPlayed(line);
    },
    async drain() { events.push('drain'); for (const line of spoken) markPlayed(line); },
  };
  const client = { messages: { stream(body) {
    assert.deepEqual(body.cache_control, { type: 'ephemeral' });
    const snapshot = structuredClone(body.messages);
    const chatOnly = typeof snapshot[0]?.content === 'string' && snapshot[0].content.startsWith('{');
    if (!chatOnly) {
      if (previousMain) assert.deepEqual(snapshot.slice(0, previousMain.length), previousMain, 'main signed history must stay append-only across chat interludes');
      previousMain = snapshot;
    } else {
      assert.deepEqual(body.tool_choice, { type: 'none' });
      assert.equal(snapshot.flatMap(m => Array.isArray(m.content) ? m.content : []).some(b => b.type === 'tool_use'), false, 'chat context cannot contain unresolved native calls');
    }
    const number = ++requestNumber;
    requests.push({ body: structuredClone(body), chatOnly }); events.push(`decision:${number}`);
    onRequest({ number, chatOnly, body, events, spoken, chat });
    const content = turns[number - 1]; assert.ok(content, 'unexpected extra model decision');
    return {
      async *[Symbol.asyncIterator]() {
        await onStream({ number, events, chat });
        for (const b of content) if (b.type === 'text') {
          for (let offset = 0; offset < b.text.length; offset += 7)
            yield { type: 'content_block_delta', delta: { type: 'text_delta', text: b.text.slice(offset, offset + 7) } };
          yield { type: 'content_block_stop' };
        }
      },
      async finalMessage() {
        await onFinal({ number, chatOnly, events, chat });
        return { content, stop_reason: number === refusalAt ? 'refusal' : content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
          ...(number === refusalAt ? { stop_details: refusalDetails } : {}), usage: {} };
      },
    };
  } } };
  let result, error;
  try { result = await runGameAgent({ browser, vision: async () => { events.push('vision'); return {}; }, speech, client,
    inbox: { take: () => chat.splice(0) }, maxTurns: turns.length, signal, now, hostingDelayMs,
    getControl: async () => controls, log: (event, value) => logs.push({ event, ...value }),
    sleep: async () => { events.push('idle-poll'); await onIdle({ events, chat }); await new Promise(r => setTimeout(r, 1)); } }); }
  catch (e) { error = e; }
  return { result, error, moves, events, requests, logs, spoken };
}

// Immediate continuous edits need neither speech nor an explicit cue.
for (const cue of [undefined, 0]) {
  const run = await exercise([opening, [tool(edit(cue))], ending]);
  assert.ifError(run.error); assert.equal(run.result.completed, true); assert.equal(run.moves, 1);
  assert.ok(run.events.indexOf('played:1:2') < run.events.indexOf('execute'), 'opening speech finishes before any game action');
}

const finishOpening = deferred();
const openingPrefetch = await exercise([opening, [tool(edit())], ending], {
  onWaitLine({ turn, index }) { if (turn === 1 && index === 2) return finishOpening.promise; },
  onRequest({ number, events }) { if (number === 2) assert.equal(events.includes('played:1:2'), false); },
  onFinal({ number }) { if (number === 2) finishOpening.resolve(); },
});
assert.ifError(openingPrefetch.error);
assert.ok(openingPrefetch.events.indexOf('decision:2') < openingPrefetch.events.indexOf('played:1:2'));
assert.ok(openingPrefetch.events.indexOf('played:1:2') < openingPrefetch.events.indexOf('execute'));

// Once the last line starts and tools finish, the next decision overlaps that line.
const overlap = await exercise([opening, [text('[smug] This form needs therapy\n[happy] I am billing it by the rule\n'), tool(edit())], ending], {
  onRequest({ number, spoken }) { if (number === 3) assert.equal(spoken.find(l => l.lineId === '2:2').status, 'playing'); },
});
assert.ifError(overlap.error);
assert.ok(overlap.events.indexOf('started:2:2') < overlap.events.indexOf('decision:3'));
assert.ok(overlap.events.indexOf('decision:3') < overlap.events.indexOf('played:2:2'));

for (const anchor of [1, 2, 3]) {
  const run = await exercise([opening, [text('[smug] Setup\n[happy] Payoff\n[neutral] Chat you saw nothing\n'), tool(edit(anchor))], ending]);
  assert.ifError(run.error); assert.ok(run.events.indexOf(`played:2:${anchor}`) < run.events.indexOf('execute'));
}
for (const bad of [tool(edit(-1)), tool(edit(4)), tool(edit(1.5)), tool(edit(2)), tool(edit('1')), tool(edit(null)), tool(edit(1), 'unknown')]) {
  const run = await exercise([opening, [text('[smug] Try this\n'), bad], [tool(edit())], ending]);
  assert.ifError(run.error); assert.equal(run.moves, 1);
  const results = run.requests[2].body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
  assert.equal(results.at(-1).is_error, true);
}
const blockedOpening = await exercise([opening], { blockLine: '1:2' });
assert.match(blockedOpening.error.message, /blocked/); assert.equal(blockedOpening.moves, 0);
const blockedAction = await exercise([opening, [text('[smug] Cue\n'), tool(edit(1))], [tool(edit())], ending], { blockLine: '2:1' });
assert.ifError(blockedAction.error); assert.equal(blockedAction.moves, 1);
const blockedEnding = await exercise([opening, [tool(edit())], ending], { blockLine: '3:1' });
assert.match(blockedEnding.error.message, /Ending speech was blocked/);

// While an action runs, only a separate chat-only decision is allowed. It may stay silent.
for (const interlude of [[text('[smug] Nice backseat license did it come in a cereal box\n')], [], [tool(edit())]]) {
  const action = deferred();
  const run = await exercise([opening, [text('[smug] This website is a side quest with rent\n'), tool(edit())], interlude, ending], {
    async onExecute({ chat }) { chat.push({ user: 'viewer', text: 'I could do this faster' }); await action.promise; },
    onRequest({ number, chatOnly, events }) { if (number === 3) { assert.equal(chatOnly, true); assert.equal(events.includes('execute_done'), false); } },
    onFinal({ number }) { if (number === 3) action.resolve(); },
  });
  assert.ifError(run.error); assert.equal(run.moves, 1, 'chat-only requests never run browser tools');
  assert.equal(run.requests[3].chatOnly, false);
  if (!interlude.length) assert.ok(run.logs.some(l => l.event === 'chat_reply_skipped'));
  if (interlude.some(b => b.type === 'tool_use')) assert.ok(run.logs.some(l => l.event === 'chat_tools_rejected'));
}

// No chat: await the in-flight action without spending a model decision or inventing filler.
const action = deferred();
const quiet = await exercise([opening, [text('[neutral] This form has main character syndrome\n'), tool(edit())], ending], {
  onExecute: () => action.promise, onIdle: () => action.resolve(),
});
assert.ifError(quiet.error); assert.equal(quiet.requests.length, 3); assert.ok(quiet.events.includes('idle-poll'));

// User-authorized hosting can continue a paragraph without chat while a tool runs.
// It uses only pre-tool facts, never starts another action, and keeps native history intact.
const hostingAction = deferred();
const hostingDuringWait = await exercise([opening, [text('[smug] This password wants a passport\n'), tool(edit())],
  [text('[neutral] It started as a text box\n[teasing] Now it needs travel documents\n[smug] I should have packed a suitcase\n')], ending], {
  hostingDelayMs: 0,
  async onExecute({ browser, passed }) { browser.lastGameObservation = passed; await hostingAction.promise; },
  onRequest({ number, body, events }) {
    if (number === 3) {
      const context = JSON.parse(body.messages[0].content);
      assert.deepEqual(body.tool_choice, { type: 'none' });
      assert.equal(context.chat.messages.length, 0);
      assert.equal(context.game, null, 'interludes must not narrate a frozen or partly updated live game state');
      assert.equal(context.browser, null);
      assert.equal(context.presentation.focus, null);
      assert.equal(events.includes('execute_done'), false);
    }
  },
  onFinal({ number }) { if (number === 3) hostingAction.resolve(); },
});
assert.ifError(hostingDuringWait.error); assert.equal(hostingDuringWait.moves, 1);
assert.equal(hostingDuringWait.spoken.filter(l => l.turnId === 3).length, 3, 'a connected passage is not truncated to one quip');
assert.ok(hostingDuringWait.logs.some(l => l.event === 'decision' && l.mode === 'hosting'));

// Spent material gets one empty attempt, then waits; it cannot burn API calls on filler.
const spentAction = deferred();
const spent = await exercise([opening, [tool(edit())], [], ending], {
  hostingDelayMs: 0, onExecute: () => spentAction.promise,
  onIdle: ({ events }) => { if (events.includes('decision:3')) spentAction.resolve(); },
});
assert.ifError(spent.error); assert.equal(spent.requests.length, 4);
assert.equal(spent.logs.filter(l => l.event === 'hosting_skipped').length, 1);

// Even a productive topic has a bounded continuation budget for a single pending job.
const boundedAction = deferred();
const bounded = await exercise([opening, [tool(edit())],
  [text('[smug] Start a useful comparison\n[neutral] Develop it\n')],
  [text('[teasing] Continue the same comparison\n[smug] Bring it back to the game\n')], ending], {
  hostingDelayMs: 0, onExecute: () => boundedAction.promise,
  onIdle: ({ events }) => { if (events.includes('decision:4')) boundedAction.resolve(); },
});
assert.ifError(bounded.error);
assert.equal(bounded.logs.filter(l => l.event === 'decision' && l.mode === 'hosting').length, 2);
assert.equal(bounded.moves, 1);

const rejectedAction = deferred();
const rejectedHosting = await exercise([opening, [tool(edit())], [tool(edit())], ending], {
  hostingDelayMs: 0, onExecute: () => rejectedAction.promise,
  onFinal({ number }) { if (number === 3) rejectedAction.resolve(); },
});
assert.ifError(rejectedHosting.error); assert.equal(rejectedHosting.moves, 1);
assert.ok(rejectedHosting.logs.some(l => l.event === 'hosting_tools_rejected'));

// An aside whose source operation finished before its first line is generated is
// discarded, so a late response cannot become obsolete live narration.
const staleAction = deferred();
const staleAside = await exercise([opening, [tool(edit())], [text('[neutral] This obsolete aside must never be queued\n')], ending], {
  hostingDelayMs: 0, onExecute: () => staleAction.promise,
  async onStream({ number }) { if (number === 3) { staleAction.resolve(); await new Promise(r => setTimeout(r, 2)); } },
});
assert.ifError(staleAside.error);
assert.equal(staleAside.spoken.some(line => line.turnId === 3), false);
assert.ok(staleAside.logs.some(line => line.event === 'hosting_discarded'));

// Present the newly returned scene on the matching screen. The following decision
// may be prepared at the last line's START, but its edit waits for that scene's END.
const sceneFinished = deferred(); let sceneEdits = 0;
const sceneSync = await exercise([opening, [tool(edit())],
  [text('[smug] There is the new number requirement\n[neutral] The field is still waiting for a digit\n')],
  [tool({ actions: [{ op: 'observe' }] })], [tool(edit())], ending], {
  completeOn: 3,
  onExecute({ browser, events }) {
    if (++sceneEdits === 1) browser.lastGameObservation = { url: GAME_URL, password: 'abcde', rules: [
      { number: 1, text: 'Five characters', passed: true }, { number: 2, text: 'Include a digit', passed: false }], dead: false };
    else if (sceneEdits === 2) assert.equal(events.includes('played:3:2'), false, 'read-only observation can overlap the current presentation');
    else assert.ok(events.includes('played:3:2'), 'screen cannot advance before its presentation finishes');
  },
  onRequest({ number, body, events }) {
    if (number === 3) { assert.deepEqual(body.tool_choice, { type: 'none' }); assert.match(body.messages.at(-1).content.at(-1)?.text || body.messages.at(-1).content, /Include a digit/); }
    if (number === 4) { assert.equal(events.includes('played:3:2'), false); assert.ok(events.includes('started:3:2')); }
  },
  onFinal({ number }) { if (number === 5) sceneFinished.resolve(); },
  async onTurnFinished({ turn }) { if (turn === 3) await sceneFinished.promise; },
});
assert.ifError(sceneSync.error); assert.equal(sceneEdits, 3);

// A tool waiting for the FINAL line's end must not stop a chat reply at that line's START.
const cueDone = deferred();
const waitingCue = await exercise([opening, [text('[smug] One\n[happy] Two\n[neutral] Three\n'), tool(edit(3))],
  [text('[smug] Chat your confidence has no supporting evidence\n')], ending], {
  onFinal({ number, chat }) { if (number === 2) chat.push({ user: 'viewer', text: 'skill issue' }); if (number === 3) cueDone.resolve(); },
  onWaitLine({ turn, index }) { if (turn === 2 && index === 3) return cueDone.promise; },
  onRequest({ number, events }) { if (number === 3) assert.equal(events.includes('execute'), false); },
});
assert.ifError(waitingCue.error);
assert.ok(waitingCue.events.indexOf('started:2:3') < waitingCue.events.indexOf('decision:3'));
assert.ok(waitingCue.events.indexOf('decision:3') < waitingCue.events.indexOf('execute'));

// Queueing the final line is not enough to unlock the next decision.
const finalStart = deferred(); let checkedGate = false;
const delayed = exercise([opening, [text('[smug] Last line\n'), tool(edit())], ending], {
  async onLastStart({ turn, events }) { if (turn === 2) { await new Promise(r => setTimeout(r, 5)); assert.equal(events.includes('decision:3'), false); checkedGate = true; finalStart.resolve(); await finalStart.promise; } },
});
assert.ifError((await delayed).error); assert.equal(checkedGate, true);

const multiple = await exercise([opening, [tool(edit()), tool(edit())], ending], { completeOn: 2, controls: { skip: {} } });
assert.ifError(multiple.error); assert.equal(multiple.moves, 2);
const failed = await exercise([opening, [tool(edit())]], { failAction: true });
assert.ok(failed.logs.some(l => l.event === 'tool_result' && l.is_error));

// Connected actions can be silent, but two silent game decisions must lead back
// to hosting the show, even with no viewer messages. No per-action narration.
const hosting = await exercise([opening, [tool(edit())], [tool(edit())],
  [text('[smug] This password form has more attachment issues than my chat\n')],
  [tool(edit())], [tool(edit())], [text('[happy] At this point the password deserves its own tax return\n')],
  [tool(edit())], ending], {
  completeOn: 5,
  onRequest({ number, body, events }) {
    if ([4, 7].includes(number)) {
      assert.deepEqual(body.tool_choice, { type: 'none' });
      assert.equal(events.filter(e => e === 'execute').length, number === 4 ? 2 : 4);
    }
  },
});
assert.ifError(hosting.error); assert.equal(hosting.moves, 5);
assert.equal(hosting.logs.filter(l => l.event === 'decision' && l.mode === 'commentary').length, 2);

// Empty or moderation-blocked required commentary cannot buy more silent actions.
for (const attempt of ['empty', 'blocked', 'laugh-only']) {
  const run = await exercise([opening, [tool(edit())], [tool(edit())],
    attempt === 'blocked' ? [text('[smug] First audience beat\n')] : attempt === 'laugh-only' ? [text('[smug] !laugh\n')] : [],
    [text('[happy] This site is an unpaid internship with a text box\n')], [tool(edit())], ending], {
    completeOn: 3, blockLine: attempt === 'blocked' ? '4:1' : undefined,
    onRequest({ number, body, events }) {
      if (number === 5) {
        assert.deepEqual(body.tool_choice, { type: 'none' });
        assert.equal(events.filter(e => e === 'execute').length, 2);
      }
    },
  });
  assert.ifError(run.error); assert.equal(run.moves, 3);
  assert.ok(run.logs.some(l => l.event === 'audience_beat_required' && l.retryingUnheardBeat));
}

// Real audible silence also requests commentary, without waiting for two moves.
let clock = Date.now();
const quietGap = await exercise([opening, [tool(edit())],
  [text('[smug] The website wants a password and apparently a character arc\n')], [tool(edit())], ending], {
  completeOn: 2, now: () => clock,
  onExecute() { clock = Date.now() + 5000; },
  onRequest({ number, body, events }) {
    if (number === 3) { assert.deepEqual(body.tool_choice, { type: 'none' }); assert.equal(events.filter(e => e === 'execute').length, 1); }
  },
});
assert.ifError(quietGap.error);
const openingTool = await exercise([[...opening, tool(edit())]]);
assert.match(openingTool.error.message, /No tools allowed during opening/); assert.equal(openingTool.moves, 0);
for (const details of [undefined, { type: 'refusal', category: null, explanation: null },
  { type: 'refusal', category: 'fixture_category', explanation: 'Fixture public explanation', fallback_credit_token: 'must-not-be-logged' }]) {
  const refused = await exercise([opening, []], { refusalAt: 2, refusalDetails: details });
  assert.match(refused.error.message, /Decision stopped: refusal/); assert.equal(refused.moves, 0);
  const logged = refused.logs.find(l => l.event === 'decision' && l.turnId === 2);
  assert.equal(logged.stop_reason, 'refusal');
  if (details?.explanation) assert.match(refused.error.message, /Fixture public explanation/);
  assert.equal(JSON.stringify(logged).includes('must-not-be-logged'), false);
}
console.log('game agent ok: connected hosting during pending tools, bounded/spent-topic waits, frozen facts, no interlude actions, proactive cadence, final-line overlap, immutable history and verified ending');

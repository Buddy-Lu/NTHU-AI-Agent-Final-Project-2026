// Short text-only performance rehearsal. Fixed visible scenarios, never a game run.
// Explicit --run uses the existing Anthropic key; no browser, TTS or avatar requests.
import Anthropic from '@anthropic-ai/sdk';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { GAME_SYSTEM, GAME_TOOLS } from '../game/agent.mjs';
import { AUDIENCE_DIRECTION, HOSTING_DIRECTION, CHAT_DIRECTION, gameChatNote } from '../game/presentation.mjs';
import { parseLine } from '../agent/voice.mjs';

if (!process.argv.includes('--run')) {
  console.log('Text-only rehearsal: node --env-file=.env tests/presentation-rehearsal.mjs --run [--out directory]');
  process.exit(0);
}
const args = process.argv.slice(2), outIndex = args.indexOf('--out');
const dir = resolve(outIndex >= 0 ? args[outIndex + 1] : join('game', 'runs', 'presentation-rehearsal-' + new Date().toISOString().replace(/[:.]/g, '-')));
await mkdir(dir, { recursive: true });
const rule = (number, text, passed = false) => ({ number, text, passed });
const cases = [
  { name: 'ordinary-rule-to-scene', focus: rule(3, 'Your password must include an uppercase letter.'), previous: ['The landlord has another demand.'], direction: AUDIENCE_DIRECTION },
  { name: 'extend-a-sponsor-premise', focus: rule(8, 'Your password must include one of our sponsors: Pepsi, Starbucks, Shell.'), previous: ['Sponsors now, so my password is basically an ad slot.'], direction: AUDIENCE_DIRECTION },
  { name: 'own-a-visible-regression', focus: rule(5, 'The digits in your password must add up to 25.'), previous: ['I finally got that image check accepted.'],
    changes: [{ revealed: [], repaired: [rule(10, 'Your password must include this CAPTCHA.', true)], regressed: [rule(5, 'The digits in your password must add up to 25.')] }], direction: AUDIENCE_DIRECTION },
  { name: 'continue-while-tool-pending', focus: rule(14, 'Your password must include the name of this country.'), previous: ['The password apparently needs a passport now.'], pending: true, direction: HOSTING_DIRECTION },
  { name: 'riff-with-viewer-not-automatic-roast', focus: rule(8, 'Your password must include one of our sponsors.'), previous: ['This account form is starting to look like a job application.'], pending: true,
    chat: [{ user: 'dad_joke_dan', text: 'your password has more requirements than my degree' }], direction: CHAT_DIRECTION },
];
const client = new Anthropic();
const results = await Promise.all(cases.map(async sample => {
  const context = { rehearsal: 'Fictional visible scenario for text-quality review only. No live game or tool execution.', date: '2026-12-06',
    game: sample.pending ? null : { rules: [sample.focus], password: '(not supplied)', dead: false },
    browser: null,
    pendingTools: sample.pending ? [{ name: 'browser', turnId: 2 }] : [],
    playback: { playing: [], queued: [], recent: [] },
    presentation: { focus: sample.pending ? null : sample.focus,
      recentVisibleChanges: sample.pending ? [] : sample.changes || [{ revealed: [sample.focus], repaired: [], regressed: [] }],
      previousGameBeat: sample.previous, liveFactsAvailable: !sample.pending },
    recentlyGeneratedSpeech: sample.previous.map(text => ({ turnId: 2, mode: 'commentary', text })),
    streamCadence: { requiresAudienceBeat: !sample.pending }, chat: gameChatNote(sample.chat || []), direction: sample.direction };
  const started = Date.now();
  try {
    const stream = client.messages.stream({ model: process.env.VOICE_MODEL || 'claude-sonnet-5-5', max_tokens: 1800,
      thinking: { type: 'adaptive' }, output_config: { effort: 'low' }, system: GAME_SYSTEM,
      tools: GAME_TOOLS, tool_choice: { type: 'none' }, messages: [{ role: 'user', content: JSON.stringify(context) }] }, { timeout: 60000 });
    const message = await stream.finalMessage();
    const text = message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    const lines = text.split('\n').filter(line => line.trim()).map(line => parseLine(line).text).filter(Boolean);
    const details = message.stop_details ? { category: message.stop_details.category, explanation: message.stop_details.explanation } : undefined;
    const result = { name: sample.name, ms: Date.now() - started, stop_reason: message.stop_reason, stop_details: details,
      text, spokenLines: lines, wordCount: lines.join(' ').split(/\s+/).filter(Boolean).length,
      toolCalls: message.content.filter(b => b.type === 'tool_use').length, usage: message.usage };
    console.log(JSON.stringify({ name: result.name, text, stop_reason: result.stop_reason }));
    return result;
  } catch (error) { const result = { name: sample.name, error: error.message }; console.log(JSON.stringify(result)); return result; }
}));
await writeFile(join(dir, 'results.json'), JSON.stringify({ kind: 'text-only fixed-scenario rehearsal; not live-game or cloned-voice acceptance', results }, null, 2));
await writeFile(join(dir, 'readout.md'), results.map(r => `## ${r.name}\n\n${r.text || r.error}\n`).join('\n'));
console.log('Rehearsal saved: ' + dir);
if (results.some(r => r.error || r.stop_reason !== 'end_turn' || r.toolCalls || !r.spokenLines?.length || r.spokenLines.length > 3)) process.exitCode = 1;

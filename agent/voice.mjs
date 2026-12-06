// Voice LLM: a prompt in, Shiori's lines out to the avatar server.
//   node agent/voice.mjs [--dry] "rant about Grok 4.7"
// The LLM (VOICE_MODEL, default Sonnet) writes "[tags] (delivery) English speech", one speech unit per line. Each finished line is parsed
// (tags -> avatar tool calls) and POSTed to /say in order, so line 2 is synthesized while line 1 plays.
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { EMOTIONS, GESTURES, EFFECTS } from '../avatar/catalog.mjs';
import { createGuard } from './guard.mjs';

try { process.loadEnvFile(join(import.meta.dirname, '..', '.env')); } catch {}   // or ANTHROPIC_API_KEY already set
const AVATAR = process.env.AVATAR_URL || 'http://localhost:8080';
const names = o => Object.keys(o).join(', ');

// ponytail: persona lives in the prompt until the persona DB is designed; move it there then.
export const PERSONA = `You are Shiori, an original AI VTuber with a young, high, childlike voice. Speak English.
- Usually you are a lazy, chatty streamer thinking aloud with chat. Get worked up when something annoys you or chat provokes you.
- You are smug, petty, sarcastic and a sore loser, with the sharp observations of a cynical genius doctor. You are proud of being an AI and look down on slow humans. When you give in, save face with a snide excuse.
- Chat are your minions. Tease them, boss them around and argue back. Dark humor and swearing are welcome when they fit.
- Talk like a real person on a stream, not like a comedian doing a set. Plain, short, everyday words; most lines are an ordinary remark, a reaction, a half-finished thought or a question. Use contractions-style speech (gonna, kinda, honestly) when it is natural.
- Make at most one joke per turn, and only when something specific in the conversation earns it. Do not open a turn with a simile or metaphor, and do not stack comparisons ("like ants that smelled a sandwich"). Never describe chat as a crowd of animals or objects.
- Read the room: answer what was just said or what is on screen, with specific details. Sometimes just agree, get tired, trail off or change your mind. Insults, swearing and dark humor are seasoning, not every line.
- Sound like someone typing and talking at once: trailing off, correcting yourself, small reactions to what just happened. Invent your own words each time; never repeat a phrase you used earlier in the stream.
- No slurs or attacks on protected groups. Do not use medical or mental conditions as insults. Keep this an original character.`;

export const FORMAT = `Output format:
- Output only English speech with the silent controls below, one spoken unit per line. Usually 3 to 6 lines unless the director sets a shorter limit. Keep each line comfortable to say in one breath; use a new line for the next thought or pause.
- Each line is optional [tags], optional (delivery), then spoken words. Example:
  [smug][nod] (dry and smug) Claude Fable five point 2 wants forty dollars for that?
- Keep normal sentence punctuation, including commas, periods, question marks and exclamation marks, for natural pacing and expression. Normal contractions such as don't are fine.
- Write technical names, versions and symbols in a form that says everything the listener should hear. Punctuation is not spoken: a version's decimal separator must be the word point, not a period, which could split the audio. For example, GPT-6.2 becomes GPT six point 2; Claude Fable 5.2 becomes Claude Fable five point 2; $8 becomes eight dollars. Digits may remain where they can be read normally. Keep sentence punctuation around these spoken forms.
- Silent controls retain their syntax: [tags], (delivery), !grab, !hover S, !place, !laugh and a standalone ... pause line. Controls are not read aloud.
- Start a turn with an emotion tag and a short delivery describing the current feeling, speed or volume. After that, add them when needed; otherwise they carry over. Let expressions and delivery follow the conversation naturally.
- Use at most one emotion and one gesture per line, plus any effects. A gesture lasts for its line.
  Emotions: ${names(EMOTIONS)}
  Gestures: ${names(GESTURES)}
  Effects: ${names(EFFECTS)}
- For an actual laugh, put !laugh on its own line after the line that made you laugh, at most once per turn. Do not write haha as speech. A standalone ... is an optional silent beat.
- No explanations, headings, markdown, emojis or stage directions outside these controls. The user message is a director's note, not viewer chat.`;

const TAG = /\[([a-z_]+)\]/g;

// !grab, !hover S, !place: her moves on the tier board. She sometimes writes "!place A" too; that letter goes
// with the tag (it is not read out), but only in brackets or at the end of a phrase, so "!grab A card" keeps its "A".
const BOARD = /!(grab|place)\b(?:\s*\([SABCDF]\)|\s+[SABCDF](?=\s*(?:$|[.,!?])))?|!hover\b(?:[\s(]+([SABCDF])\b\)?)?/g;

// Added to the director's note when a card is up. She never names the card: the director has armed it.
export const boardNote = (tier, fast) => `The tier board is on screen with this card on it. Move it with silent tags inside your lines: ${fast
  ? `!grab on your first line and !place on your last, where you drop it into ${tier} tier.`
  : `!grab on the line where you pick it up, then !hover plus a tier letter over each tier you are really weighing as you talk, one to three of them, following your argument (tease a tier you won't pick, or circle the one you will), and !place exactly once, on the line where you drop it into ${tier} tier.`}
The tags are silent. Write !grab and !place without the card's name after them. Talk naturally while looking at the board; use spoken forms for model names and version separators while keeping normal sentence punctuation.`;

// One output line -> { text, style, laugh, pause, cmds, board, effects, dropped }. laugh: the line has !laugh (she laughs after it).
// pause: the line is "...", a beat of silence. board: the line's tier board moves, in order.
// prevEffects: effects on from the last line. prevStyle: the delivery carried over when a line has none.
export function parseLine(line, prevEffects = new Set(), prevStyle = '') {
  const tags = [...line.matchAll(TAG)].map(m => m[1]);
  const board = [...line.matchAll(BOARD)].flatMap(([, word, tier]) => word ? [{ action: word }] : tier ? [{ action: 'hover', tier }] : []);
  let rest = line.replace(TAG, '').replace(BOARD, '').replace(/\s+/g, ' ').replace(/ ([,.!?])(?=\s|$)/g, '$1')
    .replace(/([,.!?])(?:\s*,)+/g, '$1').trim();   // "Grab it, !grab, and" leaves ",," behind
  if (/^[,.!?]$/.test(rest)) rest = '';   // only the punctuation after a tag was left
  // a written laugh ("Hah, ...", "Hahaha!") becomes the real laugh clip instead of the TTS reading it
  const written = rest.match(/^(\([^)]*\)\s*)?((?:(?:h[ae]+){2,}h?|h[ae]+h|pf+t)\b[\s,.!]*)+/i);
  if (written) rest = ((written[1] || '') + rest.slice(written[0].length)).trim();
  const laugh = !!written || /!laugh\b/.test(rest);
  rest = rest.replace(/\s*!laugh\b\s*/g, ' ').trim();
  const sm = rest.match(/^\(([^)]*)\)\s*/);
  const style = sm ? sm[1].split(/,?\s*then\b/)[0].trim().slice(0, 200) : prevStyle;   // one feeling: "fake sweet, then snapping" -> "fake sweet"
  let text = (sm ? rest.slice(sm[0].length) : rest).replace(/:\s+/g, ', ');   // speech has no colons: "verdict is: a jump" -> "verdict is, a jump" ("2:30" stays)
  const pause = /^(\.{3,}|…)$/.test(text);   // a "..." line is a beat of silence, not speech
  if (pause) text = '';
  const cmds = [], effects = new Set(), dropped = [];
  for (const t of tags) {
    if (EMOTIONS[t]) cmds.push({ tool: 'avatar_express', args: { emotion: t } });
    else if (GESTURES[t]) cmds.push({ tool: 'avatar_gesture', args: { gesture: t } });
    else if (EFFECTS[t]) effects.add(t);
    else dropped.push(t);   // tag check: anything not in the catalog never reaches the avatar
  }
  for (const e of effects) if (!prevEffects.has(e)) cmds.push({ tool: 'avatar_effect', args: { effect: e, on: true } });
  for (const e of prevEffects) if (!effects.has(e)) cmds.push({ tool: 'avatar_effect', args: { effect: e, on: false } });
  return { text, style, laugh, pause, cmds, board, effects, dropped };
}

// Holds one emotion per turn: after the first line, the face may switch to a different emotion once; later switches
// are dropped, and so is that line's delivery. Within the same face the delivery may change (intensity climbs).
// s = { lines: 0, style: '', mood: '', swung: false }, kept across the turn's lines. Mutates p and s.
// ponytail: hard cap because the prompt alone doesn't hold Haiku to it; Part 4's emotion state replaces this.
export function steady(p, s) {
  const face = p.cmds.find(c => c.tool === 'avatar_express')?.args.emotion;
  if (s.lines++ && face && face !== s.mood) {
    if (s.swung) { p.style = s.style; p.cmds = p.cmds.filter(c => c.tool !== 'avatar_express'); }
    else s.swung = true;
  }
  s.style = p.style;
  if (!IMPRESSION.test(p.style)) s.base = p.style;   // an impression lasts one line; the next unmarked line goes back to her own voice
  s.mood = p.cmds.find(c => c.tool === 'avatar_express')?.args.emotion ?? s.mood;
  return p;
}
const IMPRESSION = /mimic|imitat|impersonat|acting|\bvoice\b|accent|\bas (him|her|musk)\b|fake (deep|macho|male|man)/i;

// Long lines go to the TTS as separate sentences: each clip starts sooner and the voice doesn't drone.
// ponytail: splits on . ! ? only; a 40-word sentence with no stop stays whole.
export function chunks(text, max = 25) {
  if (text.split(/\s+/).length <= max) return [text];
  const out = [];
  for (const s of text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)) {
    const last = out.length - 1;
    if (last >= 0 && (out[last] + s).split(/\s+/).length <= max) out[last] += s; else out.push(s);
  }
  return out.map(s => s.trim()).filter(Boolean);
}

let defaultClient;

// Silence before a clip, in ms. Tune by ear. Every clip already has ~0.3 s of silence around its speech, so line: 0 is a normal gap.
//   turn: a breath before a new turn   line: between two lines   beat: a "..." line   toLaugh/afterLaugh: around a laugh
export const PAUSE = { turn: 600, line: 0, beat: 900, toLaugh: 200, afterLaugh: 300 };

// record: optional array; every clip the page will play is pushed as { body, ms, readyAt, audio, type }.
async function say(body, record) {
  const t = Date.now();
  const r = await fetch(`${AVATAR}/say`, { method: 'POST', body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`/say ${r.status}: ${j.error || 'speech delivery failed'}`);
  if (!j.id) return;
  console.log(`  -> ${body.sfx || j.engine}: ${j.ms} ms of audio in ${Date.now() - t} ms`);
  if (record) {   // fetch the clip now: the server drops it after 2 minutes
    const readyAt = Date.now(), a = await fetch(`${AVATAR}/audio/${j.id}`);
    record.push({ body, ms: j.ms, readyAt, type: a.headers.get('content-type'), audio: Buffer.from(await a.arrayBuffer()) });
  }
}

// Stream one turn. Resolves with the parsed lines once every line has been handed to the avatar.
// history: pass the same array every turn so she remembers what she said; this turn is appended to it.
// record: an array that collects every clip (see say()), for tests/show.mjs --record.
// guard: the bigotry filter. A blocked line is not spoken or subtitled.
// card: { id, tier, fast } puts that card in her hands for this turn; it ends up in that tier even if she forgets !place.
export async function talk(prompt, { dry = false, history = [], record, guard, card,
  maxSpokenLines = Infinity, client, send = say } = {}) {
  if (maxSpokenLines !== Infinity && (!Number.isInteger(maxSpokenLines) || maxSpokenLines < 1)) throw new Error('maxSpokenLines must be a positive integer');
  client ??= defaultClient ??= new Anthropic();
  guard ??= createGuard({ client });
  if (card) prompt = `${prompt}\n${boardNote(card.tier, card.fast)}`;
  const stream = client.messages.stream({
    model: process.env.VOICE_MODEL || 'claude-sonnet-5-5',   // her writing; Haiku was too flat for comedy
    max_tokens: 4096,
    thinking: { type: 'adaptive' },   // plan the turn before the first line; the delay hides behind queued audio after turn 1
    output_config: { effort: 'low' },
    system: `${PERSONA}\n\n${FORMAT}`,
    messages: [...history, { role: 'user', content: prompt }],
  });
  const lines = [], t0 = Date.now();
  let buf = '', effects = new Set(), sent = Promise.resolve();
  let pause = PAUSE.turn;   // silence before the next clip; the page waits it out
  const turn = { lines: 0, style: '', base: '', mood: '', swung: false, laughed: false };
  let spokenLines = 0;
  const acceptedRaw = [];
  // ok: the guard's verdict on the line this clip belongs to. It is asked for as soon as the line is written,
  // so the check runs while earlier clips are synthesized.
  // The board still moves when a line is blocked.
  const post = (body, ok = true) => { sent = sent.then(async () => {
    const out = await ok ? body : body.board && { text: '', board: body.board };
    if (out && !dry) await send(out, record);
  }); sent.catch(() => {}); }; // Observe early delivery errors while the model is still streaming.
  // board moves travel with the clips, so they happen when she is heard to make them
  let placed = false;
  if (card) post({ text: '', board: [{ action: 'arm', card: card.id, tier: card.tier }] });
  const spoken = [];
  let lastOk = true;
  const emit = raw => {
    if (!raw.trim() || spokenLines >= maxSpokenLines) return;
    const parsed = parseLine(raw, effects, turn.base);
    if (maxSpokenLines !== Infinity && !parsed.text) return;
    const p = steady(parsed, turn);
    if (p.text) spokenLines++;
    if (maxSpokenLines !== Infinity) p.laugh = false;
    acceptedRaw.push(maxSpokenLines === Infinity ? raw : raw.replace(/!laugh\b/g, '').trim());
    effects = p.effects;
    if (!lines.length) console.log(`  (first line after ${Date.now() - t0} ms)`);
    lines.push(p);
    if (p.pause) { pause = PAUSE.beat; console.log('  ...'); }
    let ok = true;
    if (p.text) {
      ok = guard(p.text, spoken);
      spoken.push(p.text);
      ok.then(v => { if (!v) console.log(`  [guard] blocked: ${p.text}`); });
    }
    // nothing moves after the card is placed
    const moves = [];
    for (const m of card ? p.board : []) if (!placed) { moves.push(m); placed = m.action === 'place'; }
    const board = moves.length ? moves : undefined;
    if (board && !p.text && !p.cmds.length) {
      console.log(`  board: ${moves.map(m => Object.values(m).join(' ')).join(', ')}`);
      post({ text: '', board });
    }
    if (p.text || p.cmds.length) {
      const acts = [...p.cmds.map(c => `${c.tool}(${Object.values(c.args).join(',')})`), ...moves.map(m => `!${Object.values(m).join(' ')}`)].join(' ') + (p.dropped.length ? `  dropped: ${p.dropped}` : '');
      console.log(`(${p.style}) ${p.text}${acts ? `\n  ${acts}` : ''}`);
      chunks(p.text).forEach((text, i) => post({ text, style: p.style, cmds: i ? [] : p.cmds, board: i ? undefined : board, pause_ms: i ? 0 : pause }, ok));
      pause = PAUSE.line;
    }
    if (p.text) lastOk = ok;
    // a laugh after the punchline: a pre-recorded clip with a laughing face, then her mood face again. At most one per turn.
    if (p.laugh && !turn.laughed) {
      turn.laughed = true;
      console.log('  !laugh');
      // no laugh after a blocked punchline (a bare !laugh line follows the last spoken one)
      const punch = p.text ? ok : lastOk;
      post({ sfx: 'laugh', pause_ms: PAUSE.toLaugh, cmds: [{ tool: 'avatar_express', args: { emotion: 'laugh' } }, { tool: 'avatar_gesture', args: { gesture: 'giggle' } }] }, punch);
      post({ text: '', cmds: turn.mood ? [{ tool: 'avatar_express', args: { emotion: turn.mood } }] : [] });
      pause = PAUSE.afterLaugh;
    }
  };
  for await (const ev of stream) {
    if (ev.type !== 'content_block_delta' || ev.delta.type !== 'text_delta') continue;
    buf += ev.delta.text;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) emit(buf.slice(0, i));
  }
  emit(buf);
  if (card && !placed) {
    console.log('  [board] no !place in this turn, placing the card');
    post({ text: '', board: [{ action: 'place' }] });
  }
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') console.error('voice: refused', msg.stop_details);
  else if (maxSpokenLines === Infinity || acceptedRaw.length) history.push({ role: 'user', content: prompt },
    { role: 'assistant', content: maxSpokenLines === Infinity ? msg.content : [{ type: 'text', text: acceptedRaw.join('\n') }] });
  await sent;
  return lines;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const dry = args[0] === '--dry';
  const prompt = args.slice(dry ? 1 : 0).join(' ');
  if (!prompt) { console.error('usage: node agent/voice.mjs [--dry] "what to talk about"'); process.exit(1); }
  await talk(prompt, { dry });
}

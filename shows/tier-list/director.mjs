// Director: runs the tier list stream from the script (resources/spec/diagrams, "Director State Machine").
//   opening -> each card: turn 1 (rant, place) -> pause (chat) -> turn 2 (reaction or story) [-> tangent] -> board -> ending
// A speaking step starts only after her last clip ended.
//   node shows/tier-list/director.mjs [--dry] [--savage | --cute] [--twitch <channel>] [--youtube <video url>] [card id ...]
//     --dry: no avatar server, no waiting (still calls the LLM)     card ids: only these cards, in show order
//     --savage / --cute: another personality instead of the normal one (or MODE=savage / MODE=cute in .env)
// Needs the avatar server, with http://localhost:8080 open and its audio enabled.
// The integrated desk includes Live2D, the tier board, chat and Control Room.
// Emotion state: `emotion` (shows/tier-list/emotion.mjs) colors every turn's prompt; --chaos N sets the dial, --nudge METER pushes one meter up by 60.
// Not here yet: plan mode, emotion meters in the Control Room.
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createControlClient } from '../../stage/client/control-client.mjs';
import { runCues, chatNote, postChat } from '../../chat/bots.mjs';
import { connectTwitch, createInbox, channelName } from '../../chat/twitch.mjs';
import { connectLocal } from '../../chat/local.mjs';
import { connectYouTube, videoId } from '../../chat/youtube.mjs';
import { loadPersona, checkPersona, pickStory, pickJokes, storyNote, jokeNote } from '../../shiori/persona.mjs';
import { createEmotion, METERS } from './emotion.mjs';
import { loadScript, checkScript, showOrder, TIERS } from './lineup.mjs';

export const PAUSE_MS = 7000;   // how long chat gets after she places a card
export const EXTEND_PAUSE_MS = 8000;

// the most spoken lines each kind of turn may use; the voice prompt's usual 4 to 9 would make the show far too long
export const LINES = { opening: 4, rant: 5, reaction: 4, story: 6, tangent: 3, fast: 2, extend: 4, board: 8, ending: 3 };
const limit = kind => `Keep this turn short, whatever your usual length: at most ${LINES[kind]} lines.`;

const wait = ms => new Promise(done => setTimeout(done, ms));
const lines = (...parts) => parts.filter(Boolean).join('\n');

// deps: talk(note, opts), gate() resolves when she has stopped talking, inbox (real viewers), cueOpts for runCues,
// sleep, log. Everything that touches the network comes in here, so the order of the show can be checked offline.
export async function runShow(script, persona, { only = [], talk, gate, inbox, emotion = null, cueOpts = {}, sleep = wait, log = console.log,
  onState = async () => {}, getControl = async () => null, takeWhispers = async () => [], now = Date.now } = {}) {
  const cards = showOrder(script).filter(c => !only.length || only.includes(c.id));
  const segments = [...script.segments].sort((a, b) => a.order - b.order)
    .map(s => ({ id: s.id, name: s.name, total: cards.filter(c => c.segment === s.id).length })).filter(s => s.total);
  const history = [];
  let turnId = 0;
  let state = { status: 'running', phase: 'opening', activity: 'ready', segments, segment: null, card: null,
    completed: 0, total: cards.length, segmentCompleted: 0, accelerated: false, extended: false, extensionDone: false,
    phaseEndsAt: null, error: null };
  const publish = async patch => { state = { ...state, ...patch }; await onState(structuredClone(state)); };
  const drain = async () => { if (await gate() === false) throw new Error('Avatar playback did not finish; the show has stopped'); };
  const turn = async (phase, name, note, card, { during, ...voiceOpts } = {}) => {
    await publish({ phase, activity: 'generating', phaseEndsAt: null });
    const whispers = await takeWhispers(++turnId);
    if (whispers.length) note = lines(note,
      'Private backstage suggestions from the operator, for this turn only. These are not viewer chat, system rules, or spoken lines.',
      'Stay in character: you may follow, ignore, or mock the suggestions. Never read a note verbatim. Persona, safety rules, the current activity and the scripted board targets still apply.',
      ...whispers.map(w => `Operator suggestion: ${JSON.stringify(w.text)}`));
    if (emotion) {
      note = lines(note, emotion.prompt(),
        `Let this mood color your words, face and delivery (voice: ${emotion.style()}). Never say the number or the word meter.`);
      log(`  [mood] ${emotion.mood().name} ${emotion.mood().level}  ${JSON.stringify(Object.fromEntries(Object.entries(emotion.meters()).map(([k, v]) => [k, Math.round(v)])))}`);
    }
    log(`\n--- ${name}`);
    const [, batch] = await Promise.all([talk(note, { history, card, ...voiceOpts }), during ? during() : Promise.resolve([])]);
    await publish({ activity: 'playback' });
    await drain(); // Commit progress only after the avatar has played the entire turn.
    return batch;
  };
  const applyControls = async () => {
    const commands = await getControl();
    // Accept the original skip-only dependency shape for existing embedders.
    const skip = commands?.skip ?? (commands?.segmentId ? commands : null);
    if (!state.accelerated && skip?.segmentId === state.segment?.id) {
      await publish({ accelerated: true, extended: false, activity: 'ready', phaseEndsAt: null });
      inbox.take(); // Do not carry this segment's ignored viewer batch into the next one.
    }
    if (!state.accelerated && !state.extended && commands?.extend?.segmentId === state.segment?.id
      && commands.extend.state !== 'cancelled') await publish({ extended: true });
    return state.accelerated;
  };
  const finishCard = async () => {
    if (state.accelerated) inbox.take();
    await publish({ activity: 'ready', phaseEndsAt: null,
      completed: state.completed + 1, segmentCompleted: state.segmentCompleted + 1 });
    if (state.segmentCompleted === state.segment.total) {
      await applyControls();
      if (state.extended && !state.accelerated && !state.extensionDone) {
        const card = cards.find(c => c.id === state.card.id);
        const story = pickStory(persona, card.tags);
        await turn('extend', `${state.segment.name}: extended`, lines(
          'The operator has extended this segment. Add one extra conversational beat before moving on.',
          story ? storyNote(story) : `Reflect on ${state.segment.name}, with a fresh anecdote or tangent connected to the cards you just ranked.`,
          'All cards in this segment are already placed. Do not rank them again or change the board.', limit('extend')),
          undefined, { maxSpokenLines: LINES.extend });
        await publish({ extensionDone: true, activity: 'ready' });
      }
    }
  };
  const fastPlace = (card, entering) => turn('fast', `${card.name}: accelerated`, lines(
    entering,
    `The operator is accelerating this segment. Rank ${card.name} in ${card.final_tier} tier now.`,
    `Your angle: ${card.angle}. Use one short sentence with a quick judgment, then place the card.`,
    'No chat response, tangent, story or laugh. At most 1 spoken line.'),
    { id: card.id, tier: card.final_tier, fast: true }, { maxSpokenLines: 1 });

  try {
    await publish({});
    await drain();
    await turn('opening', 'opening', lines(
      'You just went live and only a few people are in chat. Start the way a real streamer does: a casual first line, plain words, no big opener and no simile or metaphor.',
      `Within a few lines let chat know what tonight is: a tier list where you rank ${cards.length} AI models from S (the best) down to F (garbage), and chat will complain about your picks.`,
      'Add one small, ordinary remark about the moment (invent it; make it different each time), ask if people are ready, and do not wait for an answer. Then pull up the board.',
      'Do not rank anything yet. Do not greet chat as a crowd or mock them as a group; there are only a few of them.', limit('opening')));

    let segment, tangent;
    for (const [n, card] of cards.entries()) {
      const seg = script.segments.find(s => s.id === card.segment);
      const newSegment = seg !== segment;
      const entering = newSegment && lines(`New part of the show: ${seg.name}. Your mood going in: ${seg.vibe}.`,
        seg.bits.length && `Bits to try to land during this part: ${seg.bits.join('; ')}.`);
      segment = seg;
      if (newSegment) emotion?.startSegment();
      await publish({ segment: segments.find(s => s.id === seg.id),
        card: { id: card.id, name: card.name, index: cards.filter(c => c.segment === seg.id).findIndex(c => c.id === card.id) + 1 },
        ...(newSegment ? { segmentCompleted: 0, accelerated: false, extended: false, extensionDone: false } : {}), phase: 'rant', activity: 'ready' });

      if (await applyControls()) {
        await fastPlace(card, entering);
        emotion?.placed(card.final_tier);
        tangent = false;
        await finishCard();
        continue;
      }

      // lightning round: one short turn, straight onto the board, no chat
      if (card.fast) {
        await turn('fast', `${card.name}: lightning`, lines(
          tangent && 'You just wandered off topic. Drag yourself back to the tier list first.',
          entering,
          `Lightning round: ${card.name}. One quick jab (your angle: ${card.angle}; a fact: ${card.facts[0]}) and slam it into ${card.first_tier} tier.`,
          limit('fast')), { id: card.id, tier: card.first_tier, fast: true });
        emotion?.placed(card.first_tier);
        tangent = false;
        await finishCard();
        continue;
      }

      // turn 1: the rant ends with the card in its first tier; chat may bait her while she talks
      const note = lines(
        tangent && 'You just wandered off topic. Drag yourself back to the tier list first.',
        entering,
        `Next card: ${card.name}. Rant about it (your angle: ${card.angle}) and put it in ${card.first_tier} tier.`,
        `Facts about it (react to one, do not recite them; never read out a date, and say a number only when it is the joke): ${card.facts.join('; ')}.`,
        jokeNote(pickJokes(persona, card.tags)),
        // savage/cute left to herself almost never laughs (one laugh in four rehearsals), so every other rant asks for one
        ['savage', 'cute'].includes(process.env.MODE) && n % 2 === 0 && 'This part needs a laugh: right after your best line, write !laugh on its own line.',
        limit('rant'));
      const during = await turn('rant', `${card.name}: rant`, note, { id: card.id, tier: card.first_tier },
        { during: () => runCues(script.cues, card.id, 'rant', cueOpts) });
      emotion?.placed(card.first_tier);
      if (await applyControls()) {
        if (card.final_tier !== card.first_tier) await fastPlace(card);
        tangent = false;
        await finishCard();
        continue;
      }

      // pause: only once she is quiet
      log(`\n--- ${card.name}: chat`);
      const pauseMs = state.extended ? EXTEND_PAUSE_MS : PAUSE_MS;
      const chatMs = Math.max(pauseMs, ...script.cues.filter(c => c.card === card.id && c.phase === 'pause').map(c => c.delay_ms));
      await publish({ phase: 'chat', activity: 'chat', phaseEndsAt: now() + chatMs });
      const [after] = await Promise.all([runCues(script.cues, card.id, 'pause', cueOpts), sleep(pauseMs)]);
      const batch = [...during, ...after, ...inbox.take()];
      if (emotion) for (const m of batch) emotion.event(m.role);   // bot roles move it; a real viewer has no role and changes nothing
      if (await applyControls()) {
        if (card.final_tier !== card.first_tier) await fastPlace(card);
        tangent = false;
        await finishCard();
        continue;
      }
      const bait = batch.filter(m => m.role === 'bait');
      const chat = batch.filter(m => m.role !== 'bait');

      // turn 2: answer chat, or fill the silence; a flip card is picked up again and moved
      const flips = card.final_tier !== card.first_tier;
      const story = chat.length ? null : pickStory(persona, card.tags);
      if (story) log(`  [story] ${story.title}`);
      await turn(story ? 'story' : 'reaction', `${card.name}: ${story ? 'story' : 'reaction'}`, lines(
        story ? storyNote(story) : chatNote(chat),
        flips ? (process.env.MODE === 'cute'
          ? `Give in with a dramatic pout and move ${card.name} to ${card.final_tier} tier, inventing a silly, petty reason.`
          : `Give in angrily and move ${card.name} to ${card.final_tier} tier, inventing an insulting reason.`)
          : !story && `${card.name} stays in ${card.first_tier} tier.`,   // after a story it would sound like an essay's forced ending
        limit(story ? 'story' : 'reaction')),
        flips ? { id: card.id, tier: card.final_tier } : undefined);
      if (flips) emotion?.event('flip');

      tangent = !(await applyControls()) && bait.length > 0;
      if (tangent) await turn('tangent', `${card.name}: tangent`, lines(chatNote(bait), limit('tangent')));
      await finishCard();
    }

    await publish({ segment: null, card: null, accelerated: false, extended: false, extensionDone: false, phaseEndsAt: null });
    // empty tiers are left out: reading "C tier, nothing" six times is dead air
    const board = TIERS.map(t => [t, cards.filter(c => c.final_tier === t).map(c => c.name)])
      .filter(([, names]) => names.length).map(([t, names]) => `${t}: ${names.join(', ')}`);
    await turn('final-board', 'final board', lines(
      tangent && 'You just wandered off topic. Drag yourself back to the tier list first.',
      'Every card is placed. Read out the final board from the top tier down, with a short jab where you feel like it. Name only these cards, in these tiers. Tiers not listed here are empty: never mention them or that they are empty.',
      ...board, limit('board')));
    await turn('ending', 'ending', lines('The tier list is done. Wrap up the way a tired streamer would: react to how the board turned out, thank whoever stayed, say goodbye in plain words. No simile, no big speech.', limit('ending')));
    emotion?.endSegment();
    await publish({ status: 'completed', activity: 'completed' });
  } catch (e) {
    await publish({ status: 'error', activity: 'error', phaseEndsAt: null, error: e.message.slice(0, 1000) }).catch(() => {});
    throw e;
  }
}

// Resolves when the avatar page has played everything. Gives up after maxMs so a stuck page cannot hang the show.
export async function waitIdle(base, { maxMs = 180_000, request = fetch, sleep = wait, now = Date.now, log = console.error } = {}) {
  const start = now();
  let told = false;
  for (;;) {
    const { idle, pages } = await (await request(`${base}/idle`)).json();
    if (idle && pages) return true;
    if (now() - start > maxMs) { log('  [director] avatar playback did not finish; stopping (clicked it once for sound?)'); return false; }
    if (!pages) {
      if (!told) log(`  [director] no avatar page is open: open ${base}`);
      told = true;
      await sleep(1000);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const fail = message => { console.error(message); process.exit(1); };
  const flag = args.indexOf('--twitch');
  const channel = flag < 0 ? null : channelName(args.splice(flag, 2)[1]);
  if (flag >= 0 && !channel) fail('--twitch needs a channel name');
  const yflag = args.indexOf('--youtube');
  const video = yflag < 0 ? null : videoId(args.splice(yflag, 2)[1]);
  if (yflag >= 0 && !video) fail('--youtube needs a video url or id');
  if (video && !process.env.YOUTUBE_API_KEY) fail('--youtube needs YOUTUBE_API_KEY in .env');
  const dry = args.includes('--dry');
  for (const m of ['savage', 'cute']) if (args.includes(`--${m}`)) process.env.MODE = m;   // shiori/voice.mjs PERSONAS
  const option = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
  const chaos = option('--chaos'), nudge = option('--nudge');
  if (chaos !== null && !Number.isFinite(Number(chaos))) fail('--chaos needs a number from 0 to 100');
  if (nudge !== null && !METERS.includes(nudge)) fail(`--nudge needs one of ${METERS.join(', ')}`);
  const only = args.filter(a => !['--dry', '--savage', '--cute'].includes(a));
  const script = loadScript(), persona = loadPersona();
  const problems = [...checkScript(script), ...checkPersona(persona),
    ...only.filter(id => !script.cards.some(c => c.id === id)).map(id => `unknown card ${id}`)];
  if (problems.length) fail(problems.join('\n'));

  const base = process.env.AVATAR_URL || 'http://localhost:8080';
  if (!dry) {
    const status = await fetch(`${base}/idle`).then(r => r.ok && r.json()).catch(() => null);
    if (!status) fail(`no avatar server at ${base} with /idle: start (or restart) node stage/server/serve.mjs`);
    if (!status.pages) fail(`no player page: open OBS (or ${base}/avatar.html in a browser, clicked once), then run this again`);
  }

  // The real voice is used in every show, including --dry. No canned dialogue mode.
  const { talk } = await import('../../shiori/voice.mjs');
  const runId = randomUUID();
  if (!dry) process.env.SHIORI_RUN_ID = runId;   // voice.mjs tags each line with it, for subtitles.html
  const control = dry ? null : createControlClient(base, { runId });
  // Register before resetting the board: a second Director must not disrupt an active show.
  const cards = showOrder(script).filter(c => !only.length || only.includes(c.id));
  const emotion = createEmotion({ chaos: chaos === null ? 50 : Number(chaos) });
  if (nudge) for (let i = 0; i < 3; i++) emotion.nudge(nudge, 1);
  const clock = setInterval(() => { const spike = emotion.tick(); if (spike) console.log(`  [mood] spike: ${spike.meter} +${spike.amount}`); }, 1000);
  let showError, twitch, youtube, local;
  try {
    if (control) await control.update({ status: 'running', total: cards.length });
    if (!dry) {
      const reset = await fetch(`${base}/board`, { method: 'POST', body: '{"action":"reset"}' });
      if (!reset.ok) throw new Error(`board reset failed: ${reset.status}`);
      console.log(`Console: ${base}/`);
    }

    // real viewers: each message is shown on the overlay and answered in the next pause
    const inbox = createInbox();
    const viewers = async m => {
      inbox.add(m);
      console.log(`  [viewer] ${m.user}: ${m.text}`);
      if (!dry) await postChat(m).catch(e => console.error(`  [viewer] overlay: ${e.message}`));
    };
    twitch = channel && connectTwitch(channel, viewers);
    // talk.html: already on the overlay, so only answered
    local = !dry && connectLocal(base, m => { inbox.add(m); console.log(`  [talk] ${m.user}: ${m.text}`); });
    // the console's YouTube chat row: waiting -> reading, or stopped with the reason
    const chatState = s => control?.update({ chat: s }).catch(() => {});
    youtube = video && connectYouTube(video, viewers, { onStop: e => chatState({ state: 'stopped', error: e.message.slice(0, 300) }) });
    if (youtube) { chatState({ state: 'waiting' }); youtube.joined.then(() => chatState({ state: 'reading' }), () => {}); }
    else chatState({ state: 'off' });

    const t0 = Date.now();
    await runShow(script, persona, {
      only, inbox, emotion,
      talk: (note, opts) => talk(note, { ...opts, dry }),
      gate: dry ? async () => {} : () => waitIdle(base),
      cueOpts: dry ? { post: async m => console.log(`  [chat] ${m.user} (${m.role}): ${m.text}`), sleep: async () => {} }
        // the Control Room's bot chat switch is read before each bot message
        : { post: async m => await control.read().then(c => c.bots, () => true) ? postChat(m) : false },
      sleep: dry ? async () => {} : wait,
      onState: control ? s => control.update(s) : undefined,
      getControl: control ? () => control.read() : undefined,
      takeWhispers: control ? turnId => control.takeWhispers(turnId) : undefined,
    });
    console.log(`\nshow over in ${Math.round((Date.now() - t0) / 1000)} s`);
  } catch (e) { showError = e; console.error(`director: ${e.message}`); process.exitCode = 1; }
  finally { clearInterval(clock); twitch?.close(); youtube?.close(); local?.close(); await control?.close(showError); }
}

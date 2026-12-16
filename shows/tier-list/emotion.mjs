// Emotion State (resources/spec/diagrams, "Emotion Model"): code only, no LLM. Inputs move five meters from 0 to 100;
// the highest one is her mood, which goes to the turn prompt, the face and the TTS style.
// Not connected to the director, the voice agent or the control room yet.
// All numbers are starting values to tune.

export const BASELINE = { happy: 40, angry: 30, bored: 15, scared: 10, unhinged: 35 };
export const METERS = Object.keys(BASELINE);

export const EVENTS = {
  backseater: { angry: 15 },
  troll:      { angry: 10, unhinged: 10 },
  spoiler:    { angry: 20 },
  joker:      { happy: 15 },                  // a good joke in chat
  bait:       { unhinged: 10, bored: -20 },
  flip:       { angry: 30 },                  // chat "wins"
  placed_S:   { happy: 10 },
  placed_F:   { unhinged: 10 },
};

export const DECAY = 0.02;          // share of the way back to baseline, every second
// Per second while a segment runs; bored does not rise above about 50 from time alone (with decay).
// The diagram starts at 0.5, which levels off just under happy's baseline (40), so boredom would never be her mood.
export const BORED_PER_S = 0.7;
export const NUDGE = 20;
export const SPIKE = { min: 30, max: 60, perSecond: 1 / 60 };   // perSecond: the chance with the chaos dial at 100
export const HISTORY_S = 60;

// mood -> face and voice; `strong` replaces the face from STRONG_AT up
export const STRONG_AT = 70;
export const LOOK = {
  happy:    { face: 'happy', strong: 'laugh', style: 'bright, fast' },
  angry:    { face: 'angry', style: 'loud, shouting' },
  bored:    { face: 'sleepy', style: 'flat, slow' },
  scared:   { face: 'scared', strong: 'panic', style: 'shaky, high' },
  unhinged: { face: 'teasing', effect: 'dizzy_eyes', style: 'manic, giggly' },
};

const clamp = v => Math.min(100, Math.max(0, v));
const known = (meter) => { if (!Object.hasOwn(BASELINE, meter)) throw new Error(`unknown meter ${meter}`); };

// random: () => [0,1), passed in so the spikes can be checked offline. The caller calls tick() once a second.
export function createEmotion({ chaos = 50, random = Math.random } = {}) {
  const meters = { ...BASELINE };
  const history = [];
  let dial = clamp(chaos), running = false;

  const add = (meter, delta) => { meters[meter] = clamp(meters[meter] + delta); };
  const ranked = () => [...METERS].sort((a, b) => meters[b] - meters[a]);   // ties keep the METERS order
  const mood = () => { const name = ranked()[0]; return { name, level: Math.round(meters[name]) }; };

  return {
    meters: () => ({ ...meters }),
    history: () => history.map(h => ({ ...h })),
    chaos: () => dial,
    setChaos(value) {
      if (!Number.isFinite(value)) throw new Error(`chaos must be a number, got ${value}`);
      dial = clamp(value);
    },

    // a director event, e.g. a cue role or 'flip'. Unknown names (a real viewer has no role) change nothing.
    event(name) {
      if (!Object.hasOwn(EVENTS, name)) return false;
      for (const [meter, delta] of Object.entries(EVENTS[name])) add(meter, delta);
      return true;
    },
    placed(tier) { return this.event(`placed_${tier}`); },

    startSegment() { running = true; meters.bored = BASELINE.bored; },
    endSegment() { running = false; },

    // console steering: direction is 1 (up) or -1 (down)
    nudge(meter, direction) {
      known(meter);
      if (direction !== 1 && direction !== -1) throw new Error(`direction must be 1 or -1, got ${direction}`);
      add(meter, direction * NUDGE);
    },

    // one second. Returns the spike { meter, amount } or null.
    tick() {
      for (const m of METERS) add(m, (BASELINE[m] - meters[m]) * DECAY);
      if (running) add('bored', BORED_PER_S);
      let spike = null;
      if (random() < SPIKE.perSecond * dial / 100) {
        const meter = METERS[Math.floor(random() * METERS.length)];
        // a higher dial also hits harder: the top of the range grows with it
        const amount = Math.round(SPIKE.min + random() * (SPIKE.max - SPIKE.min) * dial / 100);
        add(meter, amount);
        spike = { meter, amount };
      }
      history.push({ ...meters });
      if (history.length > HISTORY_S) history.shift();
      return spike;
    },

    mood,
    // for the turn prompt
    prompt() {
      const [first, second] = ranked();
      return `Your mood right now: ${first.toUpperCase()} ${Math.round(meters[first])}/100, with some ${second.toUpperCase()} (${Math.round(meters[second])}/100) underneath.`;
    },
    // for a sentence without a face tag of its own: { face, effect }. effect is undefined for most moods;
    // the caller turns it off again when the mood changes (voice.mjs already tracks effects per line).
    look() {
      const { name, level } = mood(), { face, strong, effect } = LOOK[name];
      return { face: strong && level >= STRONG_AT ? strong : face, effect };
    },
    style: () => LOOK[mood().name].style,
  };
}

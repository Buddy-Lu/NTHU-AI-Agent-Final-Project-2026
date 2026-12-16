// Single source of truth for everything the avatar can do.
// Used by index.html (to render) and serve.mjs (to validate /cmd). Param ids come from Alexia.cdi3.json.

// Emotions: Ekman's 7 basic emotions plus streaming-specific ones.
// Each recipe is the target value at intensity 1; intensity t blends linearly from the model default.
export const EMOTIONS = {
  neutral:   { group: 'neutral',  label: 'Neutral', params: {} },
  smile:     { group: 'happiness', label: 'Smile', params: { ParamMouthForm: 1, ParamEyeLSmile: 0.6, ParamEyeRSmile: 0.6 } },
  happy:     { group: 'happiness', label: 'Happy', params: { ParamMouthForm: 1, ParamMouthOpenY: 0.7, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeLSmile: 1, ParamEyeRSmile: 1, ParamBrowLY: 0.5 } },
  // no grin overlay (Param54) here: it paints closed teeth over the mouth, so lip sync can't be seen while she laughs
  // a real VTuber laugh: eyes squeezed into crescents, mouth wide open in a D, cheeks flushed
  laugh:     { group: 'happiness', label: 'Laugh', params: { ParamMouthForm: 1, ParamMouthOpenY: 0.45, ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeLSmile: 1, ParamEyeRSmile: 1, ParamBrowLY: 0.6, ParamAngleY: 6, Param58: 25 } },
  excited:   { group: 'happiness', label: 'Excited', params: { Param55: 30, ParamMouthForm: 1, ParamMouthOpenY: 0.6, ParamBrowLY: 0.8, ParamAngleY: 5 } },
  sad:       { group: 'sadness',  label: 'Sad', params: { ParamMouthForm: -1, ParamBrowLY: -0.6, ParamBrowLForm: -1, ParamEyeLOpen: 0.7, ParamEyeROpen: 0.7, ParamEyeBallY: -0.5, ParamAngleY: -10 } },
  cry:       { group: 'sadness',  label: 'Cry', params: { Param59: 30, ParamMouthForm: -1, ParamMouthOpenY: 0.35, ParamBrowLY: -0.6, ParamBrowLForm: -1, ParamEyeLOpen: 0.6, ParamEyeROpen: 0.6, ParamAngleY: -8 } },
  angry:     { group: 'anger',    label: 'Angry', params: { Param57: 30, Param53: 30, ParamMouthForm: -1, ParamBrowLY: -0.8, ParamBrowLForm: 1, Param51: 0.5, Param52: 0.5, ParamAngleY: -5 } },
  pout:      { group: 'anger',    label: 'Pout', params: { Param21: 1, Param45: 1, Param48: 1, Param58: 15, ParamMouthForm: -1, ParamBrowLY: -0.4, ParamEyeBallX: 0.7, ParamAngleX: 12, ParamAngleZ: 5 } },
  scared:    { group: 'fear',     label: 'Scared', params: { Param44: 30, ParamEyeLOpen: 1.2, ParamEyeROpen: 1.2, ParamBrowLY: 1, ParamBrowLForm: -1, ParamMouthForm: -0.6, ParamMouthOpenY: 0.3, ParamAngleY: -6, ParamBodyAngleX: -6 } },
  panic:     { group: 'fear',     label: 'Panic', params: { Param56: 30, Param44: 30, ParamMouthOpenY: 0.8, ParamMouthForm: -0.5, ParamBrowLY: 1 } },
  surprised: { group: 'surprise', label: 'Surprised', params: { ParamEyeLOpen: 1.2, ParamEyeROpen: 1.2, ParamBrowLY: 1, ParamMouthOpenY: 0.8, Param45: 0.5, ParamAngleY: 6 } },
  confused:  { group: 'surprise', label: 'Confused', params: { Param43: 30, ParamBrowLForm: -0.6, Param20: 15, ParamEyeBallY: 0.5, ParamAngleZ: 14 } },
  disgust:   { group: 'disgust',  label: 'Disgusted', params: { ParamMouthForm: -1, Param20: -20, Param53: 30, Param51: 0.6, Param52: 0.6, ParamBrowLY: -0.6, ParamBrowLForm: 1, ParamEyeBallX: 0.5, ParamAngleX: -10, ParamAngleY: 4 } },
  smug:      { group: 'contempt', label: 'Smug', params: { ParamMouthForm: 1, Param20: 20, Param51: 0.7, Param52: 0.7, ParamEyeLOpen: 0.7, ParamEyeROpen: 0.7, ParamBrowLForm: -0.6, ParamAngleY: 7 } },
  shy:       { group: 'stream',   label: 'Shy', params: { Param58: 30, ParamMouthForm: 0.5, ParamEyeLOpen: 0.8, ParamEyeROpen: 0.8, ParamEyeBallX: -0.7, ParamEyeBallY: -0.5, ParamAngleX: -12, ParamAngleZ: -6 } },
  teasing:   { group: 'stream',   label: 'Teasing', params: { Param46: 1, ParamMouthOpenY: 0.4, ParamMouthForm: 1, ParamEyeLOpen: 0, ParamEyeLSmile: 1, ParamAngleZ: 8 } },
  sleepy:    { group: 'stream',   label: 'Sleepy', params: { ParamEyeLOpen: 0.25, ParamEyeROpen: 0.25, ParamBrowLY: -0.3, ParamMouthOpenY: 0.15, ParamAngleY: -10, ParamAngleZ: 10 } },
  thinking:  { group: 'stream',   label: 'Thinking', params: { ParamEyeBallX: 0.7, ParamEyeBallY: 0.8, Param20: 15, ParamMouthForm: -0.2, ParamBrowLForm: 0.5, ParamAngleX: 10, ParamAngleY: 6 } },
};

export const EMOTION_GROUPS = {
  neutral: 'Neutral', happiness: 'Happiness', sadness: 'Sadness', anger: 'Anger', fear: 'Fear',
  surprise: 'Surprise', disgust: 'Disgust', contempt: 'Contempt', stream: 'Streaming',
};

// Overlay toggles (model ships them as 0/30 switches). They stack on top of any emotion.
export const EFFECTS = {
  blush:       { label: 'Blush', param: 'Param58' },
  sweat:       { label: 'Sweat drop', param: 'Param44' },
  tears:       { label: 'Tears', param: 'Param59' },
  dizzy_eyes:  { label: 'Dizzy eyes', param: 'Param56' },
  star_eyes:   { label: 'Star eyes', param: 'Param55' },
  question:    { label: 'Question mark', param: 'Param43' },
  gloom:       { label: 'Gloom shadow', param: 'Param57' },
  grin:        { label: 'Toothy grin', param: 'Param54' },
  lollipop:    { label: 'Lollipop', param: 'Param60' },
  sunglasses:  { label: 'Sunglasses on', param: 'Param64' },
  shades_up:   { label: 'Sunglasses up', param: 'Param11' },
  odd_eye:     { label: 'Odd eyes', param: 'Param62' },
};
export const EFFECT_ON = 30;

// One-shot head/body motions. f(t) gets t in [0,1] over `ms` and returns additive offsets.
// Special keys: y (px, + is down) and s (scale factor delta) move the whole model.
const hump = t => Math.sin(Math.PI * t);
export const GESTURES = {
  nod:       { label: 'Nod', ms: 1000, f: t => ({ ParamAngleY: -14 * Math.sin(4 * Math.PI * t) * hump(t) }) },
  shake:     { label: 'Shake head', ms: 1200, f: t => ({ ParamAngleX: 18 * Math.sin(5 * Math.PI * t) * hump(t) }) },
  tilt:      { label: 'Tilt head', ms: 1400, f: t => ({ ParamAngleZ: 16 * hump(t), ParamBodyAngleZ: 4 * hump(t) }) },
  look_away: { label: 'Look away', ms: 1600, f: t => ({ ParamAngleX: -22 * hump(t), ParamEyeBallX: -0.9 * hump(t) }) },
  bounce:    { label: 'Happy bounce', ms: 900, f: t => ({ y: -28 * Math.abs(Math.sin(3 * Math.PI * t)), ParamAngleY: 4 * hump(t) }) },
  startle:   { label: 'Startle', ms: 600, f: t => ({ y: -36 * hump(Math.min(1, t * 2)), ParamAngleY: 8 * hump(t) }) },
  shiver:    { label: 'Shiver', ms: 1200, f: t => ({ ParamAngleX: 3 * Math.sin(24 * Math.PI * t), ParamBodyAngleX: 3 * Math.sin(24 * Math.PI * t + 1) }) },
  lean_in:   { label: 'Lean in', ms: 1600, f: t => ({ s: 0.07 * hump(t), ParamAngleY: -6 * hump(t) }) },
  sigh:      { label: 'Sigh', ms: 1600, f: t => ({ ParamAngleY: -12 * hump(t), ParamBodyAngleY: -6 * hump(t), y: 8 * hump(t) }) },
  sway:      { label: 'Sway', ms: 3000, f: t => ({ ParamAngleZ: 10 * Math.sin(4 * Math.PI * t), ParamBodyAngleZ: 6 * Math.sin(4 * Math.PI * t) }) },
  // the head tips up and bounces on every "ha" (about 4.6 a second) while it swings to one side and back
  giggle:    { label: 'Giggle', ms: 2600, f: t => { const ha = Math.abs(Math.sin(12 * Math.PI * t)) * hump(t);
    return { ParamAngleY: 4 * hump(t) + 6 * ha, ParamBodyAngleY: 3 * ha, ParamAngleZ: 10 * Math.sin(2 * Math.PI * t), ParamBodyAngleZ: 4 * Math.sin(2 * Math.PI * t), y: -7 * ha }; } },
};

export const OUTFITS = {
  hoodie:      { label: 'Hoodie', params: { Param16: 30, Param17: 0 } },
  hoodie_down: { label: 'Hoodie, hood down', params: { Param16: 30, Param17: 30 } },
  jacket:      { label: 'Black jacket', params: { Param16: 0, Param17: 0 } },
};
export const POSES = {
  default:      { label: 'Default', params: { Param61: 0 } },
  arms_crossed: { label: 'Arms crossed', params: { Param61: 30 } },
};

// Look direction maps x,y in [-1,1] onto head angle, eyes and a little body turn.
export const LOOK = { ParamAngleX: 20, ParamAngleY: 15, ParamEyeBallX: 1, ParamEyeBallY: 1, ParamBodyAngleX: 6 };

const keys = o => Object.keys(o);
const lines = (o, f) => Object.entries(o).map(([k, v]) => `${k}=${f(v)}`).join(', ');

// Tool definitions in MCP shape (name, description, inputSchema).
export const TOOLS = [
  {
    name: 'avatar_express',
    description: `Set Shiori's facial emotion. It holds until the next call, or reverts to neutral after duration_ms. Emotions: ${lines(EMOTIONS, e => e.label)}.`,
    inputSchema: {
      type: 'object',
      properties: {
        emotion: { type: 'string', enum: keys(EMOTIONS) },
        intensity: { type: 'number', minimum: 0, maximum: 1, default: 0.8 },
        duration_ms: { type: 'integer', minimum: 100, maximum: 60000 },
      },
      required: ['emotion'], additionalProperties: false,
    },
  },
  {
    name: 'avatar_effect',
    description: `Turn an overlay effect on or off. Effects stack on top of the emotion. Effects: ${lines(EFFECTS, e => e.label)}.`,
    inputSchema: {
      type: 'object',
      properties: { effect: { type: 'string', enum: keys(EFFECTS) }, on: { type: 'boolean' } },
      required: ['effect', 'on'], additionalProperties: false,
    },
  },
  {
    name: 'avatar_gesture',
    description: `Play a one-shot head/body motion on top of the current emotion. Gestures: ${lines(GESTURES, g => g.label)}.`,
    inputSchema: {
      type: 'object',
      properties: { gesture: { type: 'string', enum: keys(GESTURES) }, intensity: { type: 'number', minimum: 0, maximum: 1.5, default: 1 } },
      required: ['gesture'], additionalProperties: false,
    },
  },
  {
    name: 'avatar_look',
    description: 'Turn head and eyes toward a point. x: -1 = screen left, 1 = screen right. y: -1 = down, 1 = up. 0,0 looks at the camera. Holds until changed.',
    inputSchema: {
      type: 'object',
      properties: { x: { type: 'number', minimum: -1, maximum: 1 }, y: { type: 'number', minimum: -1, maximum: 1 } },
      required: ['x', 'y'], additionalProperties: false,
    },
  },
  {
    name: 'avatar_outfit',
    description: `Change outfit and/or arm pose. Outfits: ${lines(OUTFITS, o => o.label)}. Poses: ${lines(POSES, p => p.label)}.`,
    inputSchema: {
      type: 'object',
      properties: { outfit: { type: 'string', enum: keys(OUTFITS) }, pose: { type: 'string', enum: keys(POSES) } },
      additionalProperties: false,
    },
  },
  {
    name: 'avatar_reset',
    description: 'Back to neutral: emotion neutral, all effects off, looking at the camera, gestures stopped. Outfit and pose are kept.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'avatar_mouth',
    description: 'Mouth openness for lip sync, 0 = closed, 1 = fully open. Meant for the TTS module at frame rate, not for the LLM.',
    inputSchema: {
      type: 'object',
      properties: { open: { type: 'number', minimum: 0, maximum: 1 } },
      required: ['open'], additionalProperties: false,
    },
  },
];

// Minimal JSON Schema check for the subset used above. Returns an error string or null.
export function validate(tool, args) {
  const def = TOOLS.find(t => t.name === tool);
  if (!def) return `unknown tool: ${tool}`;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return 'args must be an object';
  const { properties, required = [] } = def.inputSchema;
  for (const k of required) if (!(k in args)) return `missing ${k}`;
  for (const [k, v] of Object.entries(args)) {
    const p = properties[k];
    if (!p) return `unknown argument: ${k}`;
    if (p.type === 'string' && typeof v !== 'string') return `${k} must be a string`;
    if (p.type === 'boolean' && typeof v !== 'boolean') return `${k} must be a boolean`;
    if ((p.type === 'number' || p.type === 'integer') && (typeof v !== 'number' || !Number.isFinite(v))) return `${k} must be a number`;
    if (p.type === 'integer' && !Number.isInteger(v)) return `${k} must be an integer`;
    if (p.enum && !p.enum.includes(v)) return `${k} must be one of ${p.enum.join(', ')}`;
    if (p.minimum !== undefined && v < p.minimum) return `${k} must be >= ${p.minimum}`;
    if (p.maximum !== undefined && v > p.maximum) return `${k} must be <= ${p.maximum}`;
  }
  return null;
}

// How loud the page plays a clip, in dB, from its delivery and words. The TTS makes every clip about equally loud,
// so a scream would sound like a mutter without this. Above 0 dB the page soft-clips, so loud lines crunch like a hot mic.
// Tune by ear.
export const LOUDNESS = { scream: 8, loud: 4, quiet: -3 };
export function loudness(style = '', text = '') {
  // screaming: said so, or shouted in caps ("SHUT UP!", "NOOO!")
  if (/scream|shriek|screech/i.test(style) || /!/.test(text) && /\b[A-Z]{2,}\s+[A-Z]{2,}\b|\b[A-Z]{4,}!/.test(text)) return LOUDNESS.scream;
  if (/shout|yell|furious|loud|rage|tantrum|roar|snap/i.test(style)) return LOUDNESS.loud;
  if (/whisper|mumbl|mutter|quiet|soft|breath|bored|lazy|flat|sleepy/i.test(style)) return LOUDNESS.quiet;
  return 0;
}

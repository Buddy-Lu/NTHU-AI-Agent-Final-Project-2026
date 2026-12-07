// Records Shiori's laugh or scream clips once, in her own voice, through the running avatar server.
// Saves them to avatar/voice/<kind>/ (what !laugh / !scream plays) and lists them in tts-samples/index.html to rate.
// Delete the ones you don't like from that folder.
//   node tests/laughs.mjs [laugh|scream]
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const AVATAR = process.env.AVATAR_URL || 'http://localhost:8080';
const SETS = {
  laugh: [
    ['laughing hysterically, out of breath', 'Ahahahaha! Ahahahaha!'],
    ['bursting out laughing', 'Pfft, hahahahaha!'],
    ['evil giggle turning into a cackle', 'Hehehe, ahahahaha!'],
    ['can\'t stop laughing', 'Ahaha, hahaha, oh my god, hahaha!'],
    ['shrill, bratty cackle', 'Kyahahahaha!'],
    ['loud, mocking laugh', 'Hahahahaha!'],
  ],
  scream: [
    ['ear-piercing scream of pure rage', 'AAAAAAAAAAAAH!'],
    ['frustrated scream, losing it', 'Gaaaaaaaah!'],
    ['bratty tantrum shriek', 'Eeeeeeeeeeeee!'],
    ['furious growling scream', 'Raaaaaaaagh!'],
    ['screaming in disbelief', 'NOOOOOOOOOO!'],
  ],
};
const kind = process.argv[2] || 'laugh';
if (!SETS[kind]) { console.error('usage: node tests/laughs.mjs [laugh|scream]'); process.exit(1); }
const out = join(import.meta.dirname, '..', 'avatar', 'voice', kind);
const samples = join(import.meta.dirname, '..', 'tts-samples');

mkdirSync(out, { recursive: true });
const entries = [];
for (const [i, [style, text]] of SETS[kind].entries()) {
  const r = await (await fetch(`${AVATAR}/say`, { method: 'POST', body: JSON.stringify({ text, style, voice: 'shiori' }) })).json();
  if (!r.id) { console.log(`${i + 1}: FAILED ${r.error}`); continue; }
  const a = await fetch(`${AVATAR}/audio/${r.id}`);
  if (a.headers.get('content-type') !== 'audio/ogg') { console.log(`${i + 1}: fell back to SAPI, skipped`); continue; }
  const file = `${kind}-${i + 1}-${r.ms}ms.ogg`;
  writeFileSync(join(out, file), Buffer.from(await a.arrayBuffer()));
  console.log(`${i + 1} (${style}) ${text}: ${r.ms} ms -> avatar/voice/${kind}/${file}`);
  entries.push({ file: `../avatar/voice/${kind}/${file}`, engine: `${kind} (shiori)`, voice: `${i + 1}. (${style}) ${text}`, device: `${r.ms} ms` });
}
const page = join(samples, 'index.html');
if (entries.length) writeFileSync(page, readFileSync(page, 'utf8').replace('const CLIPS=[', `const CLIPS=[${entries.map(e => JSON.stringify(e)).join(',')},`));
console.log(`${entries.length} ${kind} clips saved`);

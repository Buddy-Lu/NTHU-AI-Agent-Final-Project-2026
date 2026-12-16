// Start the live desk with the saved-voice school backend; no Colab connection.
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url))); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
process.env.TTS_ENGINE = 'school';
const { schoolRequest } = await import('./school.mjs');
try {
  const health = await schoolRequest({ op: 'health' });
  if (health.mode !== 'qwen' || health.visible_gpus !== 1 || health.clone_style_supported !== true)
    throw new Error('Expected a warmed CustomVoice service with the saved speaker and one GPU.');
  console.log('tts: school CustomVoice ready; saved Shiori voice, delivery styles enabled, one GPU');
  await import('../server/serve.mjs');
} catch (error) {
  console.error(`tts: ${error.message}`);
  process.exitCode = 1;
}

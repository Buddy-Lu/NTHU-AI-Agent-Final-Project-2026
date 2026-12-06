// Offline/model-free regression. The legacy avatar/tts.check.mjs needs a separate Colab installation.
import { spawnSync } from 'node:child_process';
const checks = [
  'avatar/catalog.check.mjs', 'avatar/board.check.mjs', 'avatar/playback.check.mjs',
  'agent/voice.check.mjs', 'director/director.check.mjs', 'director/control.check.mjs',
  'chat/chat.check.mjs', 'chat/twitch.check.mjs', 'persona/persona.check.mjs', 'script/script.check.mjs',
  'avatar/speech-state.check.mjs', 'avatar/speech-http.check.mjs', 'agent/speech.check.mjs',
  'game/browser.check.mjs', 'game/vision.check.mjs', 'game/presentation.check.mjs', 'game/agent.check.mjs', 'avatar/school.check.mjs',
];
for (const check of checks) {
  const child = spawnSync(process.execPath, [check], { stdio: 'inherit', windowsHide: true });
  if (child.status !== 0) { process.exitCode = 1; break; }
}
if (!process.exitCode) console.log(`All ${checks.length} model-free suites passed`);

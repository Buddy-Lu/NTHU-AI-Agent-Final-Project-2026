// JupyterHub-authenticated transport to a loopback-only TTS service. No GPU is started here.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function schoolRequest(request, { env = process.env, timeout = 300_000 } = {}) {
  return new Promise((resolve, reject) => {
    const python = env.SCHOOL_TTS_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const child = spawn(python, [fileURLToPath(new URL('./school/worker.py', import.meta.url))],
      { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', bytes = 0, settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) { child.kill(); reject(error); } else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('School TTS timed out; check the remote service.')), timeout);
    child.stdout.on('data', data => {
      bytes += data.length;
      if (bytes > 12 * 1024 * 1024) return finish(new Error('School TTS response exceeds the audio limit.'));
      output += data;
    });
    // The worker emits sanitized errors as JSON. Never forward interpreter stderr (it may contain environment data).
    child.stderr.resume();
    child.on('error', () => finish(new Error('Cannot start school TTS Python; check SCHOOL_TTS_PYTHON and install school/requirements.txt.')));
    child.stdin.on('error', () => {});
    child.on('close', code => {
      if (settled) return;
      let result;
      try { result = JSON.parse(output); }
      catch { return finish(new Error(`School TTS worker failed (${code ?? 'terminated'}); check Python dependencies.`)); }
      if (code !== 0 || !result.ok) return finish(new Error(result.error || 'School TTS request failed.'));
      finish(null, result);
    });
    child.stdin.end(JSON.stringify(request));
  });
}

let warnedStyle = false;
export async function schoolSynth(text, style = '', voice = '') {
  const result = await schoolRequest({ op: 'synthesize', text, style, voice: voice || process.env.QWEN_VOICE || 'shiori' });
  if (result.mode === 'fixture' && process.env.SCHOOL_TTS_ALLOW_FIXTURE !== '1')
    throw new Error('School TTS is serving recorded test audio, not Qwen. Use SCHOOL_TTS_ALLOW_FIXTURE=1 only for a connection test.');
  if (!['fixture', 'qwen'].includes(result.mode)) throw new Error('Unknown school TTS service mode.');
  const body = Buffer.from(result.audio || '', 'base64');
  if (body.length < 44 || body.toString('ascii', 0, 4) !== 'RIFF' || body.toString('ascii', 8, 12) !== 'WAVE'
      || !Number.isFinite(result.ms) || result.ms <= 0 || result.ms > 180_000)
    throw new Error('School TTS returned invalid WAV audio.');
  if (style && result.clone_style_supported === false && !warnedStyle) {
    warnedStyle = true;
    console.warn('tts: this school service does not support delivery styles; deploy the CustomVoice service to apply them.');
  }
  return { body, type: 'audio/wav', ms: result.ms };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  schoolRequest({ op: 'health' }).then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

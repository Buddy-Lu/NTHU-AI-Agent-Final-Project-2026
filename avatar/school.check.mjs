// Offline checks: no course account, model, GPU or LLM calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schoolRequest } from './school.mjs';

const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('SCHOOL_')) delete env[key];

test('missing configuration gives an actionable error without connecting', async () => {
  await assert.rejects(schoolRequest({ op: 'health' }, { env }), /Set SCHOOL_HUB_URL/);
});
test('invalid text and unsupported voices fail before connecting', async () => {
  await assert.rejects(schoolRequest({ op: 'synthesize', text: '' }, { env }), /1-500/);
  await assert.rejects(schoolRequest({ op: 'synthesize', text: 'hello', voice: 'Vivian' }, { env }), /only voice=shiori/);
});
test('missing interpreter does not hang or fall back to another voice', async () => {
  await assert.rejects(schoolRequest({ op: 'health' }, { env: { ...env, SCHOOL_TTS_PYTHON: 'shiori-nonexistent-python' } }), /Cannot start school TTS Python/);
});
test('a stalled worker has a bounded lifetime', async () => {
  await assert.rejects(schoolRequest({ op: 'health' }, { env, timeout: 1 }), /timed out/);
});

import assert from 'node:assert/strict';
import { createVision } from './vision.mjs';

const calls = [];
const vision = createVision({ browser: { getShot(id) { assert.equal(id, 'known'); return { data: 'evidence', mimeType: 'image/png' }; } },
  client: { messages: { async create(body) {
    calls.push(body);
    return { content: [{ type: 'text', text: calls.length === 1 ? 'Uncertain lettering. CONFIDENCE: low' : 'Visible lettering. CONFIDENCE: high' }] };
  } } } });
const result = await vision({ screenshot_id: 'known', question: 'Read visible letters' });
assert.equal(calls.length, 2); assert.equal(result.model, 'claude-sonnet-5-5');
assert.equal(calls[0].messages[0].content[0].source.data, 'evidence');
assert.ok(!JSON.stringify(calls[0]).includes('screenshot_id'), 'reader sees pixels and question, not source URL or filename');
await assert.rejects(vision({ screenshot_id: 'known', question: '' }), /specific image question/);
console.log('vision ok: screenshot evidence only, uncertainty fallback and input validation');

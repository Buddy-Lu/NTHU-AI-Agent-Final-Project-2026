import Anthropic from '@anthropic-ai/sdk';

export function createVision({ browser, client = new Anthropic(), log = () => {} } = {}) {
  return async function vision({ screenshot_id, question, detailed = false }) {
    if (typeof question !== 'string' || !question.trim() || question.length > 2000) throw new Error('A specific image question is required');
    const image = browser.getShot(screenshot_id);
    const model = detailed ? 'claude-sonnet-5-5' : process.env.VISION_MODEL || 'claude-haiku-5-5';
    const started = Date.now();
    const response = await client.messages.create({ model, max_tokens: 2200,
      system: 'You are the image-reading tool for a browser-game agent. Describe ONLY visible evidence. Never use image metadata, filenames, URLs, or hidden state. Answer the specific question concisely. For chess report orientation, side to move and every occupied square, or FEN if confident; do not use an engine. Explicitly state uncertain characters/squares. For a game CAPTCHA transcribe the visible characters exactly. For country identification describe visual clues and your best country estimate. Do not invent details. Finish with CONFIDENCE: high, medium, or low.',
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } },
        { type: 'text', text: question }] }] });
    const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    log('vision', { model, screenshot_id, question, text, ms: Date.now() - started });
    if (!detailed && /CONFIDENCE:\s*low/i.test(text)) return vision({ screenshot_id, question, detailed: true });
    return { model, description: text };
  };
}

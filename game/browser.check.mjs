// Real Microsoft MCP + Chromium against a clearly marked local fixture, no LLM or external answers.
import assert from 'node:assert/strict';
import { createGameBrowser, completed18, GAME_URL } from './browser.mjs';

const b = await createGameBrowser({ headless: true });
try {
  await b.context.route(GAME_URL, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8">
    <div contenteditable="true" role="textbox">🥚abc99</div>
    <div class="rule"><div class="rule-top">Rule 1</div><div class="rule-desc">fixture passed requirement</div></div>
    <div class="rule rule-error"><div class="rule-top">Rule 2</div><div class="rule-desc">fixture failing requirement</div></div>` }));
  const first = await b.execute({ actions: [{ op: 'navigate', url: GAME_URL }] });
  assert.equal(first.rules[0].passed, true); assert.equal(first.rules[1].passed, false);
  assert.equal(first.rules[0].images, 0); assert.equal(first.password, '🥚abc99');
  const changed = await b.execute({ actions: [{ op: 'select', text: '99' }, { op: 'type', text: '97' }] });
  assert.equal(changed.password, '🥚abc97', 'MCP typing replaces only the selected fragment');
  const appended = await b.execute({ actions: [{ op: 'press', key: 'Control+End' }, { op: 'type', text: '🌘' }] });
  assert.equal(appended.password, '🥚abc97🌘', 'Unicode symbols survive append without clearing Paul');
  await assert.rejects(b.execute({ actions: [{ op: 'select', text: '🥚abc97' }] }), /remove Paul/);
  await assert.rejects(b.execute({ actions: [{ op: 'select', text: 'not there' }] }), /match exactly once/);
  await assert.rejects(b.execute({ actions: [{ op: 'press', key: 'Control+Home' }, { op: 'press', key: 'Delete' }] }), /Paul at risk/);
  assert.equal((await b.observe()).password, '🥚abc97🌘');
  await assert.rejects(b.execute({ actions: [{ op: 'press', key: 'Control+End' }, { op: 'type', text: 'x' }, { op: 'select', text: 'missing' }] }), /match exactly once/);
  assert.equal(b.lastGameObservation.password, '🥚abc97🌘x', 'partial failed batches still publish the latest actual password');
  await assert.rejects(b.execute({ actions: [{ op: 'new_tab', url: 'file:///not-allowed' }] }), /Only HTTP/);
  const shot = await b.execute({ actions: [{ op: 'screenshot', selector: '.rule.rule-error' }] });
  assert.equal(b.getShot(shot.captures[0].screenshot_id).mimeType, 'image/png');
  await b.execute({ actions: [{ op: 'new_tab' }] });
  assert.equal(b.activePage.url(), 'about:blank');
  await b.execute({ actions: [{ op: 'switch_tab', index: 0 }] });
  assert.equal(b.activePage.url(), GAME_URL);
  await b.gamePage.setContent(`<meta charset="utf-8"><div contenteditable="true">🥚seed</div>${Array.from({ length: 18 }, (_, i) =>
    `<div class="rule ${i === 17 ? 'rule-error' : ''}" id="r${i + 1}"><div class="rule-top">Rule ${i + 1}</div><div class="rule-desc">test condition</div></div>`).join('')}
    <script>document.querySelector('[contenteditable]').addEventListener('input',e=>{if(e.target.textContent.endsWith('finish'))document.getElementById('r18').classList.remove('rule-error')})</script>`);
  const complete = await b.execute({ actions: [{ op: 'press', target: '[contenteditable="true"]', key: 'Control+End' }, { op: 'type', text: 'finish' }, { op: 'type', text: 'must not execute' }] });
  assert.equal(complete.password, '🥚seedfinish'); assert.equal(completed18(complete), true);
  await assert.rejects(b.execute({ actions: [{ op: 'type', text: 'later edit' }] }), /No further/);
  assert.equal(completed18({ rules: Array.from({ length: 18 }, (_, i) => ({ number: i + 1, passed: true })) }), true);
  assert.equal(completed18({ rules: Array.from({ length: 18 }, (_, i) => ({ number: i + 1, passed: i !== 4 })) }), false);
  assert.equal(completed18({ dead: true, rules: Array.from({ length: 18 }, (_, i) => ({ number: i + 1, passed: true })) }), false);
  console.log('browser ok: real MCP, visible statuses, selected-text repair, emoji preservation, screenshots, tabs and all-18 validation');
} finally { await b.close(); }

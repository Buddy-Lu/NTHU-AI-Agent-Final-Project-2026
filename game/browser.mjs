import { chromium } from 'playwright';
import { createConnection } from '@playwright/mcp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const GAME_URL = 'https://neal.fun/password-game/';
export function isGameUrl(url) {
  try { const u = new URL(url); return u.origin === 'https://neal.fun' && u.pathname === '/password-game/'; } catch { return false; }
}

// Only rendered DOM is collected here. Never inspect Vue state, scripts, image filenames or map coordinates.
export function readVisibleGame() {
  const editor = document.querySelector('[contenteditable="true"]');
  const rules = [...document.querySelectorAll('.rule')].map(el => {
    const text = el.innerText.trim();
    const number = Number(text.match(/Rule\s+(\d+)/)?.[1]);
    return { number, text, passed: !el.classList.contains('rule-error'),
      selector: `.rule:has-text("Rule ${number}")`, images: el.querySelector('.rule-desc')?.querySelectorAll('img,canvas,iframe,svg').length || 0 };
  }).filter(rule => rule.number);
  return { password: editor?.innerText?.replace(/^\n$/, '') || '', editor: editor ? '[contenteditable="true"]' : null,
    rules, dead: /PAUL HAS BEEN SLAIN|GAME OVER/.test(document.body.innerText),
    visibleText: rules.length ? undefined : document.body.innerText.slice(0, 14000) };
}

export function completed18(observation) {
  return !!observation && !observation.dead && Array.from({ length: 18 }, (_, i) => i + 1)
    .every(n => observation.rules?.some(rule => rule.number === n && rule.passed));
}

export async function createGameBrowser({ headless = false, artifactDir, log = () => {}, onFrame = async () => {} } = {}) {
  const browser = await chromium.launch({ headless, args: ['--autoplay-policy=no-user-gesture-required'],
    ...(process.env.GAME_BROWSER_EXECUTABLE ? { executablePath: process.env.GAME_BROWSER_EXECUTABLE } : {}) });
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, locale: 'en-US', timezoneId: 'Asia/Taipei' });
  let gamePage = await context.newPage(), activePage = gamePage, shot = 0, latestObservation;
  const shots = new Map();
  // The supplied BrowserContext is already isolated; MCP must reuse, not create another one.
  const server = await createConnection({ browser: { isolated: false }, timeouts: { action: 10_000, navigation: 45_000 } }, () => context);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'shiori-browser', version: '1.0.0' });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  const schemas = new Map(tools.map(t => [t.name, t.inputSchema]));
  if (artifactDir) await mkdir(artifactDir, { recursive: true });

  async function call(name, input = {}) {
    if (!schemas.has(name)) throw new Error(`Playwright MCP does not provide ${name}`);
    const result = await client.callTool({ name, arguments: input }, undefined, { timeout: 60_000 });
    if (result.isError) throw new Error(result.content?.filter(c => c.type === 'text').map(c => c.text).join('\n') || 'Browser action failed');
    log('mcp', { name, input });
    return result;
  }
  function targetInput(target) {
    target = target?.replace(/^\[ref=(e\d+)\]$/, '$1');
    const schema = schemas.get('browser_click');
    return { [schema.properties.target ? 'target' : 'ref']: target, element: target };
  }
  async function observation() {
    const snapshot = await call('browser_snapshot');
    if (isGameUrl(activePage.url())) {
      const data = await activePage.evaluate(readVisibleGame);
      latestObservation = { ...data, url: activePage.url(), tab: context.pages().indexOf(activePage) };
      // Snapshot contains refs for controls, but omit iframe internals and URL metadata on this game.
      latestObservation.controls = (snapshot.content || []).filter(c => c.type === 'text').map(c => c.text)
        .join('\n').split('\n').filter(l => !/https?:|iframe|google|advert|Street View|maps\//i.test(l)).slice(0, 110).join('\n');
      return latestObservation;
    }
    return { url: activePage.url(), tab: context.pages().indexOf(activePage),
      page: (snapshot.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').slice(0, 22000),
      tabs: context.pages().map((p, i) => ({ index: i, url: p.url() })) };
  }
  async function screenshot(selector) {
    const id = `shot-${++shot}`;
    const bytes = selector ? await activePage.locator(selector).screenshot({ type: 'png' })
      : await activePage.screenshot({ type: 'png' });
    shots.set(id, { data: bytes.toString('base64'), mimeType: 'image/png', url: activePage.url() });
    if (shots.size > 40) shots.delete(shots.keys().next().value);
    if (artifactDir) await writeFile(join(artifactDir, `${id}.png`), bytes);
    await onFrame(bytes); return id;
  }
  const api = {
    context, browser, schemas,
    get gamePage() { return gamePage; },
    get activePage() { return activePage; },
    get lastGameObservation() { return latestObservation; },
    getShot(id) { const s = shots.get(id); if (!s) throw new Error('Unknown or expired screenshot; capture it again'); return s; },
    async observe() { return observation(); },
    async frame() { if (!activePage.isClosed()) return activePage.screenshot({ type: 'jpeg', quality: 70 }); },
    async execute({ actions }) {
      if (!Array.isArray(actions) || actions.length < 1 || actions.length > 8) throw new Error('Use 1–8 browser actions');
      const captures = [];
      for (const action of actions) {
        const { op, target, text, key, url, index, selector } = action;
        if (completed18(latestObservation) && !['observe', 'screenshot', 'switch_tab'].includes(op))
          throw new Error('Rules 1–18 are complete. No further game actions are allowed.');
        switch (op) {
          case 'observe': break;
          case 'navigate': {
            const destination = new URL(url);
            if (!['http:', 'https:'].includes(destination.protocol)) throw new Error('Only HTTP(S) pages are supported');
            await call('browser_navigate', { url });
            activePage = context.pages().find(p => p.url() === url) || activePage;
            if (url.startsWith(GAME_URL)) gamePage = activePage;
            break;
          }
          case 'new_tab': {
            if (url && !['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('Only HTTP(S) pages are supported');
            await call('browser_tabs', { action: 'new' });
            activePage = context.pages().at(-1);
            if (url) await call('browser_navigate', { url });
            break;
          }
          case 'switch_tab': {
            if (!Number.isInteger(index) || !context.pages()[index]) throw new Error('Invalid tab index');
            await call('browser_tabs', { action: 'select', index }); activePage = context.pages()[index]; break;
          }
          case 'click': await call('browser_click', targetInput(target)); break;
          case 'press':
            if (target) await call('browser_click', targetInput(target));
            if (isGameUrl(activePage.url()) && latestObservation?.password?.includes('🥚')) {
              if (/^(Control|Meta)\+a$/i.test(key)) throw new Error('Select only the fragment to edit; select-all would put Paul at risk');
              if (/Backspace|Delete/i.test(key)) {
                const unsafe = await activePage.evaluate(key => {
                  const e = document.querySelector('[contenteditable="true"]'), s = window.getSelection();
                  if (!e || !s?.rangeCount || !e.contains(s.anchorNode)) return false;
                  const r = s.getRangeAt(0); if (r.toString().includes('🥚')) return true;
                  if (!r.collapsed) return false;
                  if (/Control|Meta/.test(key)) return true;
                  const before = r.cloneRange(); before.selectNodeContents(e); before.setEnd(r.startContainer, r.startOffset);
                  const at = before.toString().length, egg = e.textContent.indexOf('🥚');
                  return /Backspace/i.test(key) ? at > egg && at <= egg + 2 : at >= egg && at < egg + 2;
                }, key);
                if (unsafe) throw new Error('That deletion would put Paul at risk. Select another exact substring.');
              }
            }
            await call('browser_press_key', { key }); break;
          case 'type': {
            if (typeof text !== 'string' || text.length > 2000) throw new Error('Invalid text');
            if (isGameUrl(activePage.url()) && await activePage.evaluate(() => window.getSelection()?.toString().includes('🥚')))
              throw new Error('Typing over this selection would remove Paul');
            // MCP slowly=true types at the current caret rather than replacing the field.
            await call('browser_type', { ...targetInput(target || '[contenteditable="true"]'), text, slowly: true }); break;
          }
          case 'select': {
            if (!text) throw new Error('select needs the exact unique text to replace');
            if (isGameUrl(activePage.url()) && latestObservation?.password?.includes('🥚') && text.includes('🥚'))
              throw new Error('This selection would remove Paul. Select only the fragment that needs repair.');
            const locator = activePage.locator(target || '[contenteditable="true"]');
            await locator.evaluate((el, value) => {
              const content = el.textContent, first = content.indexOf(value);
              if (first < 0 || content.indexOf(value, first + 1) >= 0) throw new Error('Selection text must match exactly once');
              const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
              let node, offset = 0, start, end;
              while ((node = walker.nextNode())) {
                const next = offset + node.textContent.length;
                if (!start && first < next) start = [node, first - offset];
                if (first + value.length <= next && start) { end = [node, first + value.length - offset]; break; }
                offset = next;
              }
              if (!start || !end) throw new Error('Cannot select this range');
              const range = document.createRange(); range.setStart(...start); range.setEnd(...end);
              el.focus(); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
            }, text); break;
          }
          case 'scroll': await activePage.mouse.wheel(0, Math.max(-1800, Math.min(1800, action.pixels || 500))); break;
          case 'screenshot': captures.push({ screenshot_id: await screenshot(selector), selector }); break;
          default: throw new Error(`Unsupported browser operation ${op}`);
        }
        if (isGameUrl(activePage.url()) && !['observe', 'screenshot'].includes(op)) {
          const current = await activePage.evaluate(readVisibleGame);
          latestObservation = { ...current, url: activePage.url(), tab: context.pages().indexOf(activePage) };
          if (current.dead) throw new Error('The page reports game failure');
          if (completed18(current)) break;
        }
      }
      const state = await observation();
      return { ...state, captures, tabs: context.pages().map((p, i) => ({ index: i, url: p.url() })) };
    },
    async close() { await client.close().catch(() => {}); await server.close().catch(() => {}); await browser.close(); },
  };
  return api;
}

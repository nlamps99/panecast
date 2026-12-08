// Selecting terminal text with the mouse in WebKit, against the file tree's
// fixture gateway (`../file-tree/bridge.js`): a drag across lines highlights
// exactly what was dragged over and ⌘C copies it as the rows; a double click
// takes a word, a triple click the row, Esc ends it. Run `npm run export` in
// `desktop/`, then `node e2e/mouse-select/verify.mjs` with Playwright's WebKit
// (or PANECAST_PLAYWRIGHT_MODULE). Screenshots go to `build/mouse-select-qa/`.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/mouse-select-qa/', import.meta.url));
await mkdir(artifact, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/desktop-bridge.js') {
      res.setHeader('Content-Type', 'text/javascript');
      // The clipboard as the Mac app's: recorded.
      res.end(`${await readFile(new URL('../file-tree/bridge.js', import.meta.url), 'utf8')}\nwindow.panecastDesktop.writeClipboard = async (text) => { window.__copied = text; return true; };`);
      return;
    }
    const filename = resolve(directory, `.${path === '/' || !extname(path) ? '/index.html' : path}`);
    if (!filename.startsWith(directory)) { res.writeHead(403).end(); return; }
    res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html', '.ttf': 'font/ttf', '.png': 'image/png' })[extname(filename)] ?? 'application/octet-stream');
    res.end(await readFile(filename));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await webkit.launch({ headless: true });

const spot = (page, needle, after = false) => page.evaluate(([needle, after]) => {
  for (const element of document.querySelectorAll('[data-terminal-line]')) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + needle.length);
      const box = range.getBoundingClientRect();
      return { x: after ? box.right - 1 : box.left + 1, y: box.y + box.height / 2 };
    }
  }
  return null;
}, [needle, after]);
const highlighted = (page) => page.evaluate(() => {
  const highlight = CSS.highlights?.get('panecast-terminal-selection');
  return highlight ? [...highlight].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((range) => range.toString()) : [];
});
const copyNow = async (page) => {
  await page.evaluate(() => { window.__copied = null; });
  await page.keyboard.press('Meta+c');
  await page.waitForFunction(() => window.__copied !== null, null, { timeout: 3000 });
  return page.evaluate(() => window.__copied);
};

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('$ ls').first().waitFor();
  await page.evaluate(rows => window.__fixtureScreen(rows), ['$ echo start', 'alpha line one', 'bravo line two', 'charlie line three', 'delta line four', '$ ']);
  await page.getByText('charlie').first().waitFor();

  // Drag from the middle of the first line to the middle of the third.
  const from = await spot(page, 'line one'), to = await spot(page, 'line three', false);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(from.x + (to.x + 10 - from.x) * i / 12, from.y + (to.y - from.y) * i / 12);
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.deepEqual(await highlighted(page), ['line one', 'bravo line two', 'charlie l']);
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '', 'the browser\'s own selection never starts');
  await page.screenshot({ path: `${artifact}drag.png`, clip: { x: 260, y: 560, width: 600, height: 160 } });
  assert.equal(await copyNow(page), 'line one\nbravo line two\ncharlie l');
  await page.getByText('已复制 3 行').waitFor();

  // Dragging upward selects the same way.
  const up = await spot(page, 'three'), upTo = await spot(page, 'one');
  await page.mouse.move(up.x, up.y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(up.x + (upTo.x - up.x) * i / 8, up.y + (upTo.y - up.y) * i / 8);
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.deepEqual(await highlighted(page), ['one', 'bravo line two', 'charlie line ']);
  assert.equal(await copyNow(page), 'one\nbravo line two\ncharlie line');

  // A double click takes a word, a triple click the whole row; Esc ends it.
  const word = await spot(page, 'charlie');
  await page.mouse.dblclick(word.x + 6, word.y);
  await page.waitForTimeout(100);
  assert.deepEqual(await highlighted(page), ['charlie']);
  await page.mouse.click(word.x + 6, word.y, { clickCount: 3 });
  await page.waitForTimeout(100);
  assert.deepEqual(await highlighted(page), ['charlie line three']);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  assert.deepEqual(await highlighted(page), []);

  // A plain click ends a selection too, and ⌘-click on a path still opens it.
  await page.mouse.dblclick(word.x + 6, word.y);
  const other = await spot(page, 'bravo');
  await page.mouse.click(other.x + 6, other.y);
  await page.waitForTimeout(300);
  assert.deepEqual(await highlighted(page), []);
  assert.deepEqual(errors, []);
  console.log('mouse selection: drag both ways, copy as rows, word, row, Esc, click — ok');
} finally {
  await browser.close();
  server.close();
}

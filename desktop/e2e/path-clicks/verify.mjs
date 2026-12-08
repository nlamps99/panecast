// ⌘-click on paths in WebKit, against the file tree's fixture gateway
// (`../file-tree/bridge.js`): a long path the terminal wrapped onto two
// lines, a path in Chinese quotes, and a path in the 纯净 view's text. Run
// `npm run export` in `desktop/`, then `node e2e/path-clicks/verify.mjs`
// with Playwright's WebKit (or PANECAST_PLAYWRIGHT_MODULE).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/desktop-bridge.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(await readFile(new URL('../file-tree/bridge.js', import.meta.url))); return; }
    const filename = resolve(directory, `.${path === '/' || !extname(path) ? '/index.html' : path}`);
    if (!filename.startsWith(directory)) { res.writeHead(403).end(); return; }
    res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html', '.ttf': 'font/ttf', '.png': 'image/png' })[extname(filename)] ?? 'application/octet-stream');
    res.end(await readFile(filename));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await webkit.launch({ headless: true });

/** The middle of `needle` in the first matching element's text. */
const spotOf = (page, selector, needle) => page.evaluate(([selector, needle]) => {
  for (const element of document.querySelectorAll(selector)) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1);
      const box = range.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }
  }
  return null;
}, [selector, needle]);
const commandClick = async (page, spot) => {
  assert.ok(spot, 'the text is on screen'); await page.keyboard.down('Meta'); await page.mouse.click(spot.x, spot.y); await page.keyboard.up('Meta'); };
const lastRead = (page) => page.evaluate(() => window.panecastFixture.calls.filter(c => c.method === 'project.read').at(-1)?.params.path ?? null);

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('$ ls').first().waitFor();
  // Wrapped to the window, as most people keep it.
  const wrap = page.getByRole('button', { name: '切换为自动折行' });
  if (await wrap.count()) await wrap.click();

  const long = `/fixture/app/${'很长的文件夹名字/'.repeat(9)}最后一篇_四个人.html`;
  await page.evaluate(rows => window.__fixtureScreen(rows), ['$ claude', `⏺ 已写入 ${long} ，请查看`, '  已保存到 “./notes/计划.md”。', '$ ']);
  await page.getByText('最后一篇').first().waitFor();
  const pieces = await page.evaluate(() => [...document.querySelectorAll('[data-terminal-row]')].filter(el => /很长|最后一篇/.test(el.textContent)).length);
  assert.ok(pieces >= 2, `the path wraps onto ${pieces} lines`);

  // The wrapped path's second half and its first half both open the whole path.
  await commandClick(page, await spotOf(page, '[data-terminal-line]', '最'));
  await page.waitForFunction(() => window.panecastFixture.calls.some(c => c.method === 'project.read' && c.params.path.endsWith('最后一篇_四个人.html')), null, { timeout: 5000 });
  assert.equal(await lastRead(page), long);
  await page.getByRole('tab', { name: '终端 A', exact: true }).click();
  await commandClick(page, await spotOf(page, '[data-terminal-line]', 'fixture'));
  await page.waitForTimeout(400);
  assert.equal(await lastRead(page), long);
  await page.getByRole('tab', { name: '终端 A', exact: true }).click();

  // Chinese quotes and a full stop are not part of the path.
  await commandClick(page, await spotOf(page, '[data-terminal-line]', '计'));
  await page.waitForFunction(() => window.panecastFixture.calls.at(-1)?.params?.path === 'notes/计划.md' || window.panecastFixture.calls.some(c => c.params?.path === 'notes/计划.md'), null, { timeout: 5000 });
  assert.equal(await lastRead(page), 'notes/计划.md');
  await page.getByRole('tab', { name: '终端 A', exact: true }).click();

  // In 纯净, a path in what Claude wrote opens too.
  await page.evaluate(() => {
    const c = window.__fixtureConversation;
    c.items.push({ id: 'a9', type: 'agentMessage', sequence: 99, phase: 'final', text: '已写入 ./docs/报告_第二版.html，请查看' });
    Object.assign(c, { active: false, revision: 'r9' });
  });
  await page.getByRole('tab', { name: '纯净模式：只显示对话文字，工具调用折叠' }).click();
  await page.getByText(/报告_第二版/).first().waitFor({ timeout: 15_000 });
  await commandClick(page, await spotOf(page, '[data-path-text]', '版'));
  await page.waitForFunction(() => window.panecastFixture.calls.some(c => c.method === 'project.read' && c.params.path === 'docs/报告_第二版.html'), null, { timeout: 5000 });
  assert.deepEqual(errors, []);
  console.log('path clicks: wrapped path, Chinese quotes, 纯净 text — ok');
} finally {
  await browser.close();
  server.close();
}

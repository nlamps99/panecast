// The Mac app's themes and terminal colours in WebKit, against the file-tree
// fixture gateway (`../file-tree/bridge.js`): no real gateway, credentials or
// input. That bridge clears localStorage on every load, so this one keeps the
// appearance key across the reload a theme switch makes.
//
// Run `npm run export` in `desktop/` (or `expo export --platform web` into
// desktop/web with desktop-bridge.js injected), then
// `node e2e/appearance/verify.mjs` with Playwright and its WebKit browser
// installed (or PANECAST_PLAYWRIGHT_MODULE pointing at its index.mjs).
// Screenshots go to `build/appearance-qa/`.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/appearance-qa/', import.meta.url));
await mkdir(artifact, { recursive: true });
const KEY = 'panecast.appearance.v1';
const fixture = await readFile(new URL('../file-tree/bridge.js', import.meta.url), 'utf8');
const WINDOW = 'qa.window-background';
const bridge = `(() => { window.__kept = [${JSON.stringify(KEY)}, ${JSON.stringify(WINDOW)}].map((key) => [key, localStorage.getItem(key)]); })();\n${fixture}\n`
  + `(() => { for (const [key, value] of window.__kept) if (value) localStorage.setItem(key, value);`
  // The native window colour (set_window_background), recorded for the checks below.
  + ` window.panecastDesktop.setWindowBackground = async (color) => { localStorage.setItem(${JSON.stringify(WINDOW)}, color); }; })();\n`;
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/desktop-bridge.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bridge); return; }
    const filename = resolve(directory, `.${path === '/' || !extname(path) ? '/index.html' : path}`);
    if (!filename.startsWith(directory)) { res.writeHead(403).end(); return; }
    res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html', '.ttf': 'font/ttf', '.png': 'image/png' })[extname(filename)] ?? 'application/octet-stream');
    res.end(await readFile(filename));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await webkit.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const terminal = async () => {
  await page.goto(base);
  await page.getByText('README.md  src  docs').first().waitFor();
  await page.waitForTimeout(400);
};
const background = () => page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="terminal-output"]')).backgroundColor);
const card = (name) => page.getByRole('radio', { name: new RegExp(`^主题：${name}，`) });

try {
  await terminal();
  assert.equal(await background(), 'rgb(26, 27, 38)', 'the default theme');
  await page.screenshot({ path: `${artifact}night-terminal.png` });

  await page.goto(`${base}/appearance`);
  await card('夜蓝').waitFor();
  assert.equal(await card('夜蓝').getAttribute('aria-checked'), 'true');
  await page.screenshot({ path: `${artifact}appearance-page.png`, fullPage: true });

  const expected = { 浅色: 'rgb(255, 255, 255)', 暖纸: 'rgb(246, 239, 222)', 豆沙绿: 'rgb(199, 237, 204)', 纯黑: 'rgb(0, 0, 0)', 暗紫: 'rgb(40, 42, 54)' };
  const canvas = { 浅色: '#f2f2f7', 暖纸: '#efe7d3', 豆沙绿: '#bfe3c4', 纯黑: '#000000', 暗紫: '#282a36' };
  for (const [name, rgb] of Object.entries(expected)) {
    // The click saves the theme and reloads the page, as the app does.
    await Promise.all([page.waitForEvent('load'), card(name).click()]);
    await card(name).waitFor();
    assert.equal(await card(name).getAttribute('aria-checked'), 'true', `${name} in use after the reload`);
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), WINDOW), canvas[name], `${name}: the Mac window takes the theme's colour`);
    await page.screenshot({ path: `${artifact}${name}-appearance.png` });
    await terminal();
    assert.equal(await background(), rgb, `${name} terminal background`);
    // The page behind the app follows too (no dark band while it loads).
    assert.notEqual(await page.evaluate(() => document.documentElement.style.backgroundColor), '');
    await page.screenshot({ path: `${artifact}${name}-terminal.png` });
    await page.goto(`${base}/appearance`);
    await card(name).waitFor();
  }

  // Terminal colours, font and spacing change live, without a reload: the
  // terminal stays open in the app while the settings change.
  await terminal();
  const loads = [];
  page.on('load', () => loads.push(Date.now()));
  const span = page.getByText('README.md  src  docs').first();
  const before = await span.evaluate((node) => getComputedStyle(node).color);
  await page.getByRole('tab', { name: '设置' }).or(page.getByRole('button', { name: '设置' })).first().click();
  await page.getByRole('button', { name: /^主题「/ }).click();
  await page.getByRole('radio', { name: '背景：#002b36' }).click();
  await page.getByRole('radio', { name: '文字：#93a1a1' }).click();
  await page.getByRole('radio', { name: '行距：宽松' }).click();
  await page.getByRole('radio', { name: '字体：系统等宽' }).click();
  await page.screenshot({ path: `${artifact}custom-preview.png` });
  await page.getByRole('button', { name: '返回设置' }).click();
  await page.getByRole('tab', { name: '终端' }).or(page.getByRole('button', { name: '终端', exact: true })).first().click();
  await span.waitFor();
  assert.deepEqual(loads, [], 'no reload for terminal colours');
  assert.equal(await background(), 'rgb(0, 43, 54)');
  const style = await span.evaluate((node) => ({ color: getComputedStyle(node).color, font: getComputedStyle(node).fontFamily, height: getComputedStyle(node).lineHeight }));
  assert.notEqual(style.color, before);
  assert.equal(style.color, 'rgb(147, 161, 161)');
  assert.match(style.font, /ui-monospace|SFMono/);
  // A coloured span (the cursor block) follows too.
  const cursor = await page.evaluate(() => { const node = [...document.querySelectorAll('[data-testid="terminal-output"] span')].find((el) => getComputedStyle(el).backgroundColor === 'rgb(147, 161, 161)'); return Boolean(node); });
  assert.ok(cursor, 'the cursor takes the new text colour');
  await page.screenshot({ path: `${artifact}custom-terminal.png` });

  // Restoring the defaults keeps the theme.
  await page.goto(`${base}/appearance`);
  await page.getByRole('button', { name: '恢复终端和对话的默认外观' }).click();
  const saved = JSON.parse(await page.evaluate((key) => localStorage.getItem(key), KEY));
  assert.deepEqual({ theme: saved.theme, terminalBackground: saved.terminalBackground, font: saved.font }, { theme: 'dracula', terminalBackground: null, font: 'geist' });
  assert.deepEqual(errors, []);
  console.log(`appearance ok; screenshots in ${artifact}`);
} finally {
  await browser.close();
  server.close();
}

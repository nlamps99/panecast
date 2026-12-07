// The 纯净 (clean) presentation in WebKit, against the file tree's fixture
// gateway (`../file-tree/bridge.js`), whose Claude conversation includes what
// Claude Code itself adds. Run `npm run export` in `desktop/`, then
// `node e2e/clean-mode/verify.mjs` with Playwright's WebKit (or
// PANECAST_PLAYWRIGHT_MODULE). Screenshots go to `build/clean-mode-qa/`.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/clean-mode-qa/', import.meta.url));
await mkdir(artifact, { recursive: true });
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
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('$ ls').first().waitFor();
  await page.getByRole('tab', { name: '纯净模式：只显示对话文字，工具调用折叠' }).click();
  const log = page.getByTestId('terminal-clean-log');
  await log.getByText('帮我把登录页的报错修一下').waitFor();
  const text = await log.innerText();
  // What was said and written stays; Claude Code's own messages go; Markdown loses its marks.
  for (const shown of ['先看一下', '登录', '/review 42', '已修好', '报错来自', 'token']) assert.ok(text.includes(shown), shown);
  for (const hidden of ['task-notification', '<command-name>', '**', '## ']) assert.ok(!text.includes(hidden), hidden);
  // The calls are one folded line, opened into one line per call, each opened into its output.
  assert.ok(text.includes('运行了 1 个命令 · 改了 1 个文件 · 读了 1 个文件'), text);
  assert.ok(!text.includes('git status'));
  await page.screenshot({ path: `${artifact}clean-folded.png` });
  await page.getByRole('button', { name: '展开工具调用：运行了 1 个命令 · 改了 1 个文件 · 读了 1 个文件', exact: true }).click();
  await log.getByText('$ git status').waitFor();
  await log.getByText('读 src/login.ts').waitFor();
  await page.getByRole('button', { name: '展开：$ git status' }).click();
  await log.getByText('nothing to commit').waitFor();
  // What it is doing now.
  await page.getByText('正在运行 npm test -- --watch').waitFor();
  await page.screenshot({ path: `${artifact}clean-open.png` });
  // The bar under the log is the bottom of the terminal: never empty.
  const footer = page.getByTestId('terminal-clean-footer');
  // The record says a command runs; the screen is a shell prompt.
  assert.ok((await footer.innerText()).includes('正在运行 npm test -- --watch'));
  const rule = '─'.repeat(80);
  // Claude working: its own line, the empty prompt and the mode line.
  await page.evaluate(rows => window.__fixtureScreen(rows), ['⏺ 先看一下登录相关的代码。', '', '✶ Pondering… (2m 53s · ↓ 14.9k tokens · still thinking with max effort)',
    '  ⎿  Tip: Use /btw to ask a side question', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt']);
  await footer.getByText('Pondering…').waitFor();
  for (const shown of ['2m 53s · ↓ 14.9k tokens', '❯', '⏵⏵ auto mode on']) assert.ok((await footer.innerText()).includes(shown), shown);
  await page.screenshot({ path: `${artifact}clean-footer-working.png` });
  // Claude waiting, with text typed in the terminal and not sent.
  await page.evaluate(() => Object.assign(window.__fixtureConversation, { active: false, revision: 'r2' }));
  await page.evaluate(rows => window.__fixtureScreen(rows), ['⏺ 已修好', '', rule, '❯ 顺手补上测试', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)']);
  await footer.getByText('顺手补上测试').waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-testid="terminal-clean-footer"]').innerText.includes('正在'));
  await page.evaluate(rows => window.__fixtureScreen(rows), ['⏺ 已修好', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)']);
  await footer.getByText('等待输入').waitFor();
  await page.screenshot({ path: `${artifact}clean-footer-waiting.png` });
  // Claude gone: the shell prompt.
  await page.evaluate(rows => window.__fixtureScreen(rows), ['Resume this session with: claude --resume c1', '(base) nzx@mac app %']);
  await footer.getByText('(base) nzx@mac app %').waitFor();
  await page.screenshot({ path: `${artifact}clean-footer-shell.png` });
  // The 对话 view drops the task notification too, and shows the command as typed.
  await page.getByRole('tab', { name: '对话模式' }).click();
  await page.getByTestId('terminal-chat-messages').getByText('/review 42').waitFor();
  assert.ok(!(await page.getByTestId('terminal-chat-messages').innerText()).includes('task-notification'));
  assert.deepEqual(errors, []);
  console.log(`clean mode checks passed; screenshots in ${artifact}`);
} finally {
  await browser.close();
  server.close();
}

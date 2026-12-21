import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/all-computers-qa/', import.meta.url));
await mkdir(artifact, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/desktop-bridge.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(await readFile(new URL('./bridge.js', import.meta.url))); return; }
    const filename = resolve(directory, `.${path === '/' || !extname(path) ? '/index.html' : path}`);
    if (!filename.startsWith(directory)) { res.writeHead(403).end(); return; }
    res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.html': 'text/html', '.ttf': 'font/ttf', '.png': 'image/png' })[extname(filename)] ?? 'application/octet-stream');
    res.end(await readFile(filename));
  } catch { res.writeHead(404).end(); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const browser = await webkit.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(12_000);
  await page.goto(`http://127.0.0.1:${server.address().port}/?chats`);
  const tab = name => page.getByRole('tab', { name, exact: true });
  const editor = page.getByTestId('agent-chat-composer').locator('textarea');
  const writes = () => page.evaluate(() => window.panecastFixture.calls.filter(c => ['surface.input', 'surface.send_text', 'surface.send_key', 'terminal.paste'].includes(c.method)).map(c => [c.method, c.params.surface_id, c.params.text]));
  await page.getByText('窗口切换已验证', { exact: true }).waitFor();
  await editor.waitFor();
  await page.screenshot({path: `${artifact}chat.png`});
  await page.setViewportSize({width: 920, height: 690});
  await page.waitForTimeout(250);
  await page.screenshot({path: `${artifact}narrow.png`});
  await editor.fill('第一行');
  await editor.press('Shift+Enter');
  await page.keyboard.insertText('第二行');
  assert.deepEqual(await writes(), []);
  await editor.press('Enter');
  await page.waitForFunction(() => window.panecastFixture.calls.some(c => c.method === 'surface.send_text'));
  assert.deepEqual(await writes(), [['surface.send_text', 'studio-1', '第一行\n第二行']]);
  await tab('代码审查').click();
  const latest = page.getByText('审查记录 159。两个窗口都能正常打开。', { exact: true });
  await latest.waitFor();
  await page.waitForTimeout(450);
  const viewport = page.getByTestId('terminal-chat-messages');
  const box = await latest.boundingBox(), frame = await viewport.boundingBox();
  assert.ok(box && frame && box.y >= frame.y && box.y + box.height <= frame.y + frame.height,
    'opening a long conversation reveals the latest message');
  await viewport.hover();
  await page.mouse.wheel(0, -465);
  await page.waitForFunction(() => document.querySelector('[data-testid=terminal-chat-messages]').scrollTop > 0);
  await viewport.evaluate(e => e.scrollTop = e.scrollHeight);
  await page.waitForFunction(() => window.panecastFixture.calls.some(c => c.method === 'terminal.conversation' && c.params.cursor === 'older'));
  assert.equal(await editor.inputValue(), '');
  await editor.fill('请核对文件');
  await page.getByRole('button', {name: '发送消息到当前终端'}).click();
  await page.waitForFunction(() => window.panecastFixture.calls.filter(c => c.method === 'surface.send_text').length === 2);
  assert.deepEqual((await writes()).slice(1), [['surface.send_text', 'review', '请核对文件']]);
  await tab('Chief').click();
  await page.getByText('窗口切换已验证', { exact: true }).waitFor();
  await tab('zsh').click();
  await page.getByText('这是 shell').waitFor();
  assert.equal(await editor.count(), 0);
  assert.deepEqual(errors, []);
  console.log('Chief and Agent show the right transcript, submit once and switch back to shell.');
} finally {
  await browser.close();
  server.close();
}

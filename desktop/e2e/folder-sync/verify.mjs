// 文件夹同步 in WebKit: the header's sync button, the panel, a first sync
// and held deletions, against the file tree's fixture gateway plus in-memory
// folders for both ends (fixture.js). Run `npm run export` in `desktop/`,
// then `node e2e/folder-sync/verify.mjs` with Playwright's WebKit (or
// PANECAST_PLAYWRIGHT_MODULE). Screenshots go to `build/folder-sync-qa/`.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/folder-sync-qa/', import.meta.url));
await mkdir(artifact, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/desktop-bridge.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(`${await readFile(new URL('../file-tree/bridge.js', import.meta.url), 'utf8')}\n${await readFile(new URL('./fixture.js', import.meta.url), 'utf8')}`);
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
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('$ ls').first().waitFor();

  // The button sits at the right end of the terminal's header.
  const button = page.getByRole('button', { name: '文件夹同步' });
  await button.waitFor();
  const box = await button.boundingBox();
  assert.ok(box && box.x > 1100 && box.y < 80, `top right: ${JSON.stringify(box)}`);
  await button.click();
  const panel = page.getByTestId('folder-sync-panel');
  await panel.waitFor();
  // The other computer's folder defaults to the terminal's own.
  const remoteField = page.getByTestId('folder-sync-remote');
  await page.waitForFunction(() => document.querySelector('[data-testid="folder-sync-remote"]')?.value === '/fixture/app');
  await page.getByText('~/Panecast 同步/测试电脑 · app（新建）').waitFor();
  await page.screenshot({ path: `${artifact}panel-new.png` });
  assert.equal(await remoteField.inputValue(), '/fixture/app');

  // The speed limit through the server, one for all pairs.
  await panel.getByTestId('folder-sync-speed').getByRole('button', { name: '512 KB/s', exact: true }).waitFor();
  await panel.getByTestId('folder-sync-speed').getByRole('button', { name: '1 MB/s', exact: true }).click();
  // Slow transfers: the first sync shows a bar, the count and the file on its way.
  await page.evaluate(() => { window.__syncFixture.delayMs = 700; });
  await page.getByTestId('folder-sync-start').click();
  const status = page.getByTestId('folder-sync-status');
  await page.getByTestId('folder-sync-progress').waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => /首次同步：[1-9]\d* \/ 12 项/.test(document.querySelector('[data-testid="folder-sync-status"]')?.textContent ?? ''), null, { timeout: 15_000 });
  await page.getByText(/↓ 下载 figures\/plot-\d\.svg/).waitFor();
  await page.screenshot({ path: `${artifact}panel-progress.png` });
  const bar = await page.evaluate(() => document.querySelector('[data-testid="folder-sync-progress"] [role="progressbar"]')?.getAttribute('aria-valuenow'));
  assert.ok(bar !== null && Number(bar) > 0 && Number(bar) <= 100, `bar at ${bar}`);
  await page.evaluate(() => { window.__syncFixture.delayMs = 0; });
  await page.waitForFunction(() => /已同步 10 个文件/.test(document.querySelector('[data-testid="folder-sync-status"]')?.textContent ?? ''), null, { timeout: 20_000 });
  assert.equal(await page.getByTestId('folder-sync-progress').count(), 0);
  // Both ends hold the same files; the large one stayed where it was.
  const ends = await page.evaluate(() => ({ local: [...window.__syncFixture.local.items.keys()].sort(), remote: [...window.__syncFixture.remote.items.keys()].sort() }));
  assert.deepEqual(ends.local.filter((p) => !p.startsWith('figures/')), ['notes.md', 'paper/main.tex']);
  assert.equal(ends.local.filter((p) => p.startsWith('figures/')).length, 8);
  assert.deepEqual(ends.remote.filter((p) => !p.startsWith('figures/')), ['big.mov', 'notes.md', 'paper/main.tex']);
  assert.equal(await status.innerText(), (await status.innerText()).replace(/\s+/g, ' '));
  await panel.getByRole('button', { name: '跳过 1', exact: true }).click();
  await page.getByText(/big\.mov\s+30 MB，太大/).waitFor();
  await page.screenshot({ path: `${artifact}panel-synced.png` });

  // A file written on this Mac goes over.
  await page.evaluate(() => { const enc = btoa(String.fromCharCode(...new TextEncoder().encode('新草稿'))); window.__syncFixture.local.items.set('草稿.md', { size: 9, data: enc, mtime: 1_800_000_000_000 }); });
  await page.waitForFunction(() => window.__syncFixture.remote.items.has('草稿.md'), null, { timeout: 15_000 });
  await panel.getByRole('button', { name: '最近', exact: true }).click();
  await page.getByText(/↑ 上传\s+草稿\.md/).waitFor();

  // The other folder emptied: nothing is deleted here until the person says so.
  await page.evaluate(() => { for (const key of [...window.__syncFixture.remote.items.keys()]) if (key !== 'big.mov') window.__syncFixture.remote.items.delete(key); });
  await page.getByText(/对方电脑上删掉了 11 个文件/).waitFor({ timeout: 15_000 });
  assert.equal(await page.evaluate(() => window.__syncFixture.local.items.size), 11);
  await page.screenshot({ path: `${artifact}panel-confirm.png` });
  await panel.getByRole('button', { name: '不删，把文件恢复回来', exact: true }).click();
  await page.waitForFunction(() => window.__syncFixture.remote.items.size === 12, null, { timeout: 15_000 });
  await page.waitForFunction(() => /已同步/.test(document.querySelector('[data-testid="folder-sync-status"]')?.textContent ?? ''), null, { timeout: 15_000 });

  // Pausing and showing the folder in Finder reach the app.
  await panel.getByRole('button', { name: '暂停', exact: true }).click();
  await page.getByText('已暂停').first().waitFor();
  await panel.getByRole('button', { name: '在 Finder 中显示', exact: true }).click();
  assert.ok(await page.evaluate(() => window.__syncFixture.calls.some(c => c.method === 'reveal' && c.params.id === 'made-1')));
  // The pair is kept by the app, not the page.
  const saved = await page.evaluate(() => JSON.parse(window.__syncFixture.stored.get('pairs')));
  assert.equal(saved.pairs.length, 1);
  assert.equal(saved.pairs[0].remoteRoot, '/fixture/app');
  assert.equal(saved.pairs[0].paused, true);
  assert.equal(saved.speedLimit, 1024 * 1024);
  await page.getByRole('button', { name: '关闭' }).last().click();
  await page.screenshot({ path: `${artifact}header.png`, clip: { x: 900, y: 0, width: 380, height: 60 } });
  assert.deepEqual(errors, []);
  console.log('folder sync: panel, first sync, upload, held deletions, pause — ok');
} finally {
  await browser.close();
  server.close();
}

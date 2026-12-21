// The desktop sidebar with two paired computers, in WebKit against `bridge.js`:
// both are listed at once, each under its name; a terminal of the other one
// opens with one click over the connection it already had (no new socket, none
// closed), the computers keep their places, a section folds, and the filter
// covers both, and the other one's workspace renames from its right-click
// menu over that connection. Run `npm run export` in `desktop/`, then
// `node e2e/all-computers/verify.mjs` with Playwright's WebKit (or
// PANECAST_PLAYWRIGHT_MODULE). Screenshots go to `build/all-computers-qa/`.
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
  const sockets = () => page.evaluate(() => [...window.panecastFixture.opened].sort());
  const closed = () => page.evaluate(() => window.panecastFixture.calls.filter((call) => call.method === 'close').length);
  const headings = () => page.evaluate(() => [...document.querySelectorAll('[data-testid^="computer-section-"]')].map((e) => e.getAttribute('aria-label')));

  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('这是 studio-1').waitFor({ timeout: 30_000 });
  // Both computers at once: the other one's workspaces and terminals under its name.
  await page.getByRole('button', { name: '终端 laptop-2，笔记本', exact: true }).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: '终端 studio-2', exact: true }).waitFor();
  const names = await headings();
  assert.equal(names.length, 2);
  assert.match(names[0], /^工作室 Mac（当前）/);
  assert.match(names[1], /^笔记本/);
  assert.deepEqual(await sockets(), ['laptop', 'studio'], 'one connection per computer');
  // A terminal running on the other computer shows its spinner there, though it was never opened.
  await page.getByRole('button', { name: '终端 laptop-1，笔记本', exact: true }).getByTestId('terminal-running-indicator').waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="computer-section-laptop"]')].some((e) => e.getAttribute('aria-label').includes('1 个运行中')), null, { timeout: 30_000 });
  await page.screenshot({ path: `${artifact}both.png` });

  // Each computer can change its own cmux window without opening a terminal or reconnecting.
  const windows = (label) => page.getByRole('button', { name: new RegExp('^' + label + '，') });
  for (const label of ['cmux', 'cmux RC', 'cmux NIGHTLY']) {
    assert.equal(await windows(label).count(), 2);
    for (const chip of await windows(label).all()) {
      const rect = await chip.boundingBox();
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 276, label + ' fits in the sidebar');
    }
  }
  await windows('cmux NIGHTLY').last().click();
  await page.getByText('笔记本 nightly', { exact: true }).waitFor();
  await windows('cmux RC').first().click();
  await page.getByText('工作室 rc', { exact: true }).waitFor();
  await page.getByRole('button', { name: '刷新窗口和工作区' }).click();
  await windows('cmux').last().click();
  await windows('cmux').first().click();
  await page.getByRole('button', { name: '终端 studio-2', exact: true }).waitFor();
  await page.getByRole('button', { name: '终端 laptop-2，笔记本', exact: true }).waitFor();
  assert.deepEqual(await sockets(), ['laptop', 'studio']);
  assert.equal(await closed(), 0);

  // A terminal of the other computer: one click, over the connection it already had.
  await page.getByRole('button', { name: '终端 laptop-2，笔记本', exact: true }).click();
  await page.getByText('这是 laptop-2').waitFor({ timeout: 30_000 });
  const after = await headings();
  assert.match(after[0], /^工作室 Mac(?!（当前）)/, 'the computers keep their places');
  assert.match(after[1], /^笔记本（当前）/);
  await page.getByRole('button', { name: '终端 studio-2，工作室 Mac', exact: true }).waitFor({ timeout: 30_000 });
  assert.deepEqual(await sockets(), ['laptop', 'studio'], 'switching opened no connection');
  const subscribed = await page.evaluate(() => window.panecastFixture.calls.filter((call) => call.machine === 'laptop' && call.method === 'surface.subscribe').map((call) => call.params.surface_id));
  assert.deepEqual([...new Set(subscribed)], ['laptop-2'], 'only the terminal clicked is read');
  assert.equal(await closed(), 0, 'and closed none');
  await page.screenshot({ path: `${artifact}other-opened.png` });

  // And back.
  await page.getByRole('button', { name: '终端 studio-2，工作室 Mac', exact: true }).click();
  await page.getByText('这是 studio-2').waitFor({ timeout: 30_000 });
  assert.deepEqual(await sockets(), ['laptop', 'studio']);
  assert.equal(await closed(), 0);

  // The other computer's section folds, and stays folded after a reload.
  await page.getByTestId('computer-section-laptop').click();
  await page.getByRole('button', { name: '终端 laptop-1，笔记本', exact: true }).waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  await page.reload();
  await page.getByRole('button', { name: /^终端 studio-1/ }).first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.getByRole('button', { name: '终端 laptop-1，笔记本', exact: true }).count(), 0, 'still folded');
  await page.getByTestId('computer-section-laptop').click();
  await page.getByRole('button', { name: '终端 laptop-1，笔记本', exact: true }).waitFor({ timeout: 30_000 });

  // The other computer's workspace renames from its right-click menu, on that computer, over the same connection.
  await page.getByText('笔记本项目 1', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名…' }).click();
  const field = page.getByPlaceholder('工作区名称');
  assert.equal(await field.inputValue(), '笔记本项目 1');
  await field.fill('笔记本新名字');
  await page.screenshot({ path: `${artifact}rename-other.png` });
  await field.press('Enter');
  await page.getByText('笔记本新名字', { exact: true }).waitFor({ timeout: 30_000 });
  const renames = await page.evaluate(() => window.panecastFixture.calls.filter((call) => call.method === 'workspace.rename').map(({ machine, params }) => ({ machine, ...params })));
  assert.deepEqual(renames, [{ machine: 'laptop', workspace_id: 'w-laptop-1', title: '笔记本新名字' }]);
  assert.deepEqual(await sockets(), ['laptop', 'studio'], 'renaming opened no connection');
  assert.equal(await closed(), 0);
  assert.match((await headings())[0], /^工作室 Mac（当前）/, 'and did not switch computers');

  // The filter covers every computer.
  await page.getByLabel('筛选侧栏工作区').fill('laptop-1');
  await page.getByRole('button', { name: '终端 studio-1', exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '终端 laptop-1，笔记本', exact: true }).waitFor();
  await page.screenshot({ path: `${artifact}filtered.png` });
  assert.deepEqual(errors, []);
  console.log(`all computers: both listed, other opened without reconnecting, fold, rename on the other, filter — ok; screenshots in ${artifact}`);
} finally {
  await browser.close();
  server.close();
}

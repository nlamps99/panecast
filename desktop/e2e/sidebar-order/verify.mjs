// The desktop sidebar's own workspace order in WebKit, against `bridge.js`:
// cmux reordering is ignored, a workspace header drags to another place (and
// stays there after a reload), and a finished turn moves its whole workspace
// to the top without reordering its terminals. Run `npm run export` in
// `desktop/`, then `node e2e/sidebar-order/verify.mjs` with Playwright's WebKit
// (or PANECAST_PLAYWRIGHT_MODULE). Screenshots go to `build/sidebar-order-qa/`.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/sidebar-order-qa/', import.meta.url));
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
  const order = () => page.evaluate(() => [...document.querySelectorAll('[data-workspace-row]')].map((element) => element.dataset.workspaceRow));
  const waitOrder = async (expected, message) => {
    await page.waitForFunction((want) => JSON.stringify([...document.querySelectorAll('[data-workspace-row]')].map((e) => e.dataset.workspaceRow)) === want, JSON.stringify(expected), { timeout: 30_000 })
      .catch(async () => assert.deepEqual(await order(), expected, message));
  };
  const header = (title) => page.locator('[data-workspace-row]').filter({ has: page.getByText(title, { exact: true }) }).getByText(title, { exact: true });
  const workspaceLists = () => page.evaluate(() => window.panecastFixture.calls.filter((call) => call.method === 'workspace.list').length);

  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await waitOrder(['w-a', 'w-b', 'w-c', 'w-d'], 'starts in the computer’s order');

  // cmux moves D and C to its top (notifications): the sidebar keeps its rows.
  const before = await workspaceLists();
  await page.evaluate(() => window.panecastFixture.cmuxReorder(['d', 'c', 'a', 'b']));
  await page.waitForFunction((count) => window.panecastFixture.calls.filter((call) => call.method === 'workspace.list').length > count, before);
  await page.waitForTimeout(300);
  assert.deepEqual(await order(), ['w-a', 'w-b', 'w-c', 'w-d'], 'cmux’s own reordering does not move rows');

  // Drag D's header onto B's upper half: D goes between A and B.
  const from = await header('项目 D').boundingBox(), to = await header('项目 B').boundingBox();
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 24, from.y - 10, { steps: 4 });
  await page.mouse.move(to.x + 30, to.y + 2, { steps: 8 });
  await page.screenshot({ path: `${artifact}dragging.png` });
  await page.mouse.up();
  await waitOrder(['w-a', 'w-d', 'w-b', 'w-c'], 'D dropped before B');

  // Escape cancels a drag.
  const a = await header('项目 A').boundingBox(), c = await header('项目 C').boundingBox();
  await page.mouse.move(c.x + 20, c.y + c.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 20, a.y + 2, { steps: 8 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.waitForTimeout(200);
  assert.deepEqual(await order(), ['w-a', 'w-d', 'w-b', 'w-c'], 'Escape leaves the order');

  // The second terminal of C finishes a turn: the whole of C goes to the top, its terminals stay in order.
  await page.evaluate(() => window.panecastFixture.run('c2'));
  await page.getByRole('button', { name: '终端 C2', exact: true }).getByTestId('terminal-running-indicator').waitFor({ timeout: 30_000 });
  assert.deepEqual(await order(), ['w-a', 'w-d', 'w-b', 'w-c'], 'a running terminal does not move its workspace');
  await page.evaluate(() => window.panecastFixture.complete('c2'));
  await waitOrder(['w-c', 'w-a', 'w-d', 'w-b'], 'C moves to the top when its turn finishes');
  const terminalsOfC = await page.locator('[data-workspace-row="w-c"]').getByRole('button', { name: /^终端 / }).allInnerTexts();
  assert.deepEqual(terminalsOfC.map((t) => t.trim()), ['终端 C', '终端 C2'], 'terminals inside keep the computer’s order');
  await page.screenshot({ path: `${artifact}raised.png` });

  // Pinned B stays above; a drag of an unpinned workspace onto the pinned one lands at the top of the rest.
  await page.getByRole('button', { name: '置顶项目 B' }).click();
  await waitOrder(['w-b', 'w-c', 'w-a', 'w-d'], 'pinned first');
  const d = await header('项目 D').boundingBox(), b = await header('项目 B').boundingBox();
  await page.mouse.move(d.x + 20, d.y + d.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 20, b.y + 2, { steps: 10 });
  await page.mouse.up();
  await waitOrder(['w-b', 'w-d', 'w-c', 'w-a'], 'stays below the pinned group');

  // Saved on this computer: a reload (the app relaunched) shows the same order, cmux's still ignored.
  await page.reload();
  await waitOrder(['w-b', 'w-d', 'w-c', 'w-a'], 'the order survives a relaunch');
  await page.screenshot({ path: `${artifact}after-reload.png` });
  assert.deepEqual(errors, []);
  console.log(`sidebar order checks passed; screenshots in ${artifact}`);
} finally {
  await browser.close();
  server.close();
}

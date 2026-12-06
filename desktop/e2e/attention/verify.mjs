// What wants the person, in WebKit against `../sidebar-order/bridge.js`: a
// finished turn marks its terminal (not the one on screen), a question
// marks it 「?」, the menu bar's status item counts and lists them and opens
// one when chosen, ⌘J walks them and ⌘K opens any terminal by name; a
// question is no longer 待处理 once its agent finishes the turn. Run
// `npm run export` in `desktop/`, then `node e2e/attention/verify.mjs` with
// Playwright's WebKit (or PANECAST_PLAYWRIGHT_MODULE). Screenshots go to
// `build/attention-qa/`.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/attention-qa/', import.meta.url));
await mkdir(artifact, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/desktop-bridge.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(await readFile(new URL('../sidebar-order/bridge.js', import.meta.url))); return; }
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
  const sidebarTerminal = (name) => page.locator('[data-workspace-row]').getByRole('button', { name, exact: true });
  const tray = () => page.evaluate(() => window.panecastFixture.trays.at(-1));
  const waitTray = (predicate, message) => page.waitForFunction(`(${predicate})(window.panecastFixture.trays.at(-1))`, null, { timeout: 30_000 })
    .catch(async () => assert.fail(`${message}: ${JSON.stringify(await tray())}`));
  // The terminal on screen: the last one subscribed to.
  const open = () => page.evaluate(() => window.panecastFixture.calls.filter((c) => c.method === 'surface.subscribe').at(-1)?.params.surface_id);
  const waitOpen = (id) => page.waitForFunction((want) => window.panecastFixture.calls.filter((c) => c.method === 'surface.subscribe').at(-1)?.params.surface_id === want, id, { timeout: 15_000 });
  const finish = async (id) => {
    await page.evaluate((s) => window.panecastFixture.run(s), id);
    await sidebarTerminal(`终端 ${id.toUpperCase()}`).getByTestId('terminal-running-indicator').waitFor({ timeout: 30_000 });
    await page.evaluate((s) => window.panecastFixture.complete(s), id);
  };

  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await sidebarTerminal('终端 A').waitFor();
  await waitTray((model) => model && model.title === '' && model.sections.every((s) => !s.items.length), 'the menu bar starts with the icon alone');
  await waitOpen('a');

  // A turn finishes in C2 while A is on screen: C2 gets a blue dot; the menu bar counts and lists it.
  await finish('c2');
  await sidebarTerminal('终端 C2').getByTestId('terminal-result-dot').waitFor({ timeout: 30_000 });
  await waitTray((model) => model.title === '●1' && model.sections[1].items[0]?.text === '项目 C · 终端 C2', 'one new result in the menu bar');
  // A turn finishing in A, which is on screen, is seen: no mark.
  await finish('a');
  await page.waitForFunction(() => window.panecastFixture.calls.filter((c) => c.method.startsWith('terminal.conversation')).length > 0);
  await page.waitForTimeout(6000);
  assert.equal(await sidebarTerminal('终端 A').getByTestId('terminal-result-dot').count(), 0, 'the terminal on screen gets no mark');
  // Claude Code asks for permission in B: a yellow 「?」, first in the menu bar.
  await page.evaluate(() => window.panecastFixture.ask('w-b', 'b'));
  await sidebarTerminal('终端 B').getByTestId('terminal-question-mark').waitFor();
  await page.getByText('1 项待处理').waitFor();
  await waitTray((model) => model.title === '●1 ?1' && model.sections[0].items[0]?.text === '项目 B · 终端 B', 'a question and a result');
  await page.screenshot({ path: `${artifact}marks.png` });

  // ⌘J: the question first, then the result; then nothing is left.
  await page.keyboard.press('Meta+j');
  await waitOpen('b');
  await page.keyboard.press('Meta+j');
  await waitOpen('c2');
  assert.equal(await sidebarTerminal('终端 C2').getByTestId('terminal-result-dot').count(), 0, 'opening a terminal clears its dot');
  await waitTray((model) => model.sections[1].items.length === 0, 'the result is no longer new');
  await page.keyboard.press('Meta+j');
  await page.getByText('没有等你回答或新结果的终端').waitFor();

  // ⌘K: type part of a name, Enter opens it; Escape closes without opening.
  await page.keyboard.press('Meta+k');
  const panel = page.getByTestId('quick-open');
  await panel.waitFor();
  await page.screenshot({ path: `${artifact}quick-open.png` });
  await page.keyboard.type('终端 d');
  assert.deepEqual((await panel.getByRole('button').allInnerTexts()).map((t) => t.split('\n')[0]), ['终端 D']);
  await page.keyboard.press('Enter');
  await panel.waitFor({ state: 'detached' });
  await waitOpen('d');
  await page.keyboard.press('Meta+k');
  await panel.waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  assert.equal(await open(), 'd');

  // Choosing a terminal in the menu bar opens it.
  await finish('b');
  await waitTray((model) => model.sections[1].items[0]?.text === '项目 B · 终端 B', 'B finished');
  // Its question was answered in the terminal (Claude went on and finished): no longer 待处理.
  await page.getByText('1 项待处理').waitFor({ state: 'detached', timeout: 15_000 });
  const id = (await tray()).sections[1].items[0].id;
  await page.evaluate((item) => window.panecastFixture.chooseTray(item), id);
  await waitOpen('b');
  await waitTray((model) => model.title === '', 'nothing left once B is open');
  assert.deepEqual(errors, []);
  console.log(`attention checks passed; screenshots in ${artifact}`);
} finally {
  await browser.close();
  server.close();
}

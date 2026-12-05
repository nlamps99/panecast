// The desktop file tree in WebKit, against a fixture gateway (`bridge.js`): no
// real gateway, credentials, files or terminal input.
//
// Run `npm run export` in `desktop/`, then `node e2e/file-tree/verify.mjs` with
// Playwright and its WebKit browser installed (or PANECAST_PLAYWRIGHT_MODULE
// pointing at its index.mjs). Screenshots go to `build/file-tree-qa/`.
//
// Owner: the folder button opens the tree beside the terminal; folders open in
// place, folders first; a file dropped on the terminal writes its absolute
// path there; a file taken past the window's edge is fetched through
// project.file.link and handed to the native drag; a double click opens it;
// the left edge resizes the panel. Guest: the shared folder through
// share.dir.list only, never project.*, and dropped paths are relative.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';

const { webkit } = await import(process.env.PANECAST_PLAYWRIGHT_MODULE ?? 'playwright');
const directory = fileURLToPath(new URL('../../web/', import.meta.url));
const artifact = fileURLToPath(new URL('../../../build/file-tree-qa/', import.meta.url));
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
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await webkit.launch({ headless: true });
const width = 1280, height = 820;

async function open(guest) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (guest) await page.addInitScript(() => { window.__fixtureGuest = true; });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('README.md  src  docs').or(page.getByText('$ ls')).first().waitFor();
  return { page, errors };
}
const row = (page, name) => page.getByRole('button', { name, exact: true });
const center = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
async function drag(page, from, to, steps = 12) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) { await page.mouse.move(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); await page.waitForTimeout(16); }
}
const sent = (page) => page.evaluate(() => window.panecastFixture.calls.filter(c => /send_text|surface\.input|terminal\.paste/.test(c.method)).map(c => JSON.stringify(c.params)).join('\n'));
const native = (page) => page.evaluate(() => window.panecastFixture.native);
const tabs = (page) => page.locator('[role="tab"]').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')).filter(label => !['纯净模式：只显示对话文字，工具调用折叠', '对话模式', '终端模式', '终端', '来源', '收件箱', '设置'].includes(label)));
const terminalTab = (page) => page.getByRole('tab', { name: '终端 A', exact: true });

try {
  // The owner: the terminal's folder.
  {
    const { page, errors } = await open(false);
    await page.getByRole('button', { name: '显示终端所在目录的文件' }).click();
    await row(page, '展开文件夹 src').waitFor();
    const names = await page.locator('[aria-label^="展开文件夹"], [aria-label$="，单击预览，双击保持打开"]').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
    assert.deepEqual(names, ['展开文件夹 docs', '展开文件夹 src', '文件 README.md，单击预览，双击保持打开'], 'folders first, then files');
    assert.ok(await page.getByText('app', { exact: true }).isVisible(), 'the header names the terminal\'s folder');
    await row(page, '展开文件夹 src').click();
    await row(page, '文件 main.ts，单击预览，双击保持打开').waitFor();
    await row(page, '展开文件夹 lib').click();
    await row(page, '文件 util.ts，单击预览，双击保持打开').waitFor();
    const depth = async (name) => (await row(page, name).boundingBox()).x;
    await page.screenshot({ path: `${artifact}owner-tree.png` });

    // Onto the terminal: the absolute path, as the terminal's input.
    const terminal = await center(page.locator('#panecast-file-drop'));
    await drag(page, await center(row(page, '文件 main.ts，单击预览，双击保持打开')), terminal);
    await page.screenshot({ path: `${artifact}owner-drag-over-terminal.png` });
    await page.mouse.up();
    await page.waitForFunction(() => window.panecastFixture.calls.some(c => JSON.stringify(c.params).includes('/fixture/app/src/main.ts')), null, { timeout: 5000 });
    assert.match(await sent(page), /\/fixture\/app\/src\/main\.ts /);

    // Past the window's edge: fetched through the owner's link, then the native drag.
    const readme = await center(row(page, '文件 README.md，单击预览，双击保持打开'));
    await drag(page, readme, { x: width - 1, y: readme.y }, 20);
    await page.waitForFunction(() => window.panecastFixture.native.some(c => c.call === 'startFileDrag'), null, { timeout: 5000 });
    await page.mouse.up();
    const out = await native(page);
    assert.deepEqual(out.map(c => c.call), ['fetchDragFile', 'startFileDrag']);
    assert.equal(out[0].url, 'https://files.invalid/README.md');
    assert.equal(out[1].path, '/Users/qa/Library/Caches/drag-files/1/README.md');
    assert.ok(await page.evaluate(() => window.panecastFixture.calls.some(c => c.method === 'project.file.link' && c.params.path === 'README.md')));

    // A click previews the file over the terminal; Esc closes it.
    await row(page, '文件 README.md，单击预览，双击保持打开').click();
    await page.getByText('正文第一行').waitFor();
    // It opened in a preview tab after the terminal's; the terminal's tab brings the terminal back.
    assert.deepEqual(await tabs(page), ['终端 A', 'README.md（预览）']);
    await page.screenshot({ path: `${artifact}owner-preview-text.png` });
    await terminalTab(page).click();
    await page.getByText('正文第一行').waitFor({ state: 'detached' });
    await page.getByText('README.md  src  docs').waitFor();
    await page.waitForTimeout(450);

    // A double click keeps the tab open; the file view opens it with this computer's app.
    await row(page, '文件 README.md，单击预览，双击保持打开').dblclick();
    await page.getByRole('tab', { name: 'README.md', exact: true }).waitFor();
    await page.getByRole('button', { name: '打开', exact: true }).click();
    await page.waitForFunction(() => window.panecastFixture.native.some(c => c.call === 'openSharedFile'), null, { timeout: 5000 });
    assert.equal((await native(page)).at(-1).url, 'https://files.invalid/README.md');
    await terminalTab(page).click();

    // ⌘-click a path in the terminal's output: a web page, rendered without its scripts.
    const spot = await page.evaluate(() => {
      const line = [...document.querySelectorAll('[data-terminal-line]')].find(el => el.textContent.includes('已写入'));
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent.indexOf('确认书');
        if (at < 0) continue;
        const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      return null;
    });
    assert.ok(spot, 'the path is on screen');
    // A plain click does nothing; with ⌘ held it previews.
    await page.mouse.click(spot.x, spot.y);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('iframe').count(), 0);
    await page.keyboard.down('Meta');
    await page.mouse.click(spot.x, spot.y);
    await page.keyboard.up('Meta');
    const frame = page.locator('iframe[title="确认书-v3.html"]');
    await frame.waitFor();
    assert.equal(await frame.getAttribute('sandbox'), '', 'no scripts, forms or navigation');
    assert.match(await frame.getAttribute('src'), /^blob:/);
    assert.match(await frame.contentFrame().locator('body').innerText(), /分红权追加/);
    assert.ok(await page.evaluate(() => window.panecastFixture.calls.some(c => c.method === 'project.read' && c.params.path === '/fixture/app/docs/确认书-v3.html')));
    await page.screenshot({ path: `${artifact}owner-preview-html.png` });
    await page.getByRole('button', { name: '显示源码' }).click();
    await page.getByText('<h1>确认书 v3</h1>', { exact: false }).waitFor();
    assert.deepEqual(await tabs(page), ['终端 A', 'README.md', '确认书-v3.html（预览）']);
    await terminalTab(page).click();
    await frame.waitFor({ state: 'detached' });

    // A page over 4 MB (pictures inside) comes through its download link and the Mac app reads it.
    const large = await page.evaluate(() => {
      const line = [...document.querySelectorAll('[data-terminal-line]')].find(el => el.textContent.includes('大文件'));
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent.indexOf('心灯');
        if (at < 0) continue;
        const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      return null;
    });
    await page.keyboard.down('Meta');
    await page.mouse.click(large.x, large.y);
    await page.keyboard.up('Meta');
    const largeFrame = page.locator('iframe[title="心灯-确认书-v3.html"]');
    await largeFrame.waitFor();
    assert.match(await largeFrame.contentFrame().locator('body').innerText(), /大文件/);
    assert.deepEqual((await native(page)).filter(c => c.call === 'readTextFile').map(c => c.path), ['/Users/qa/Library/Caches/drag-files/1/心灯-确认书-v3.html']);
    // It took the preview tab's place; its × shows the tab beside it.
    assert.deepEqual(await tabs(page), ['终端 A', 'README.md', '心灯-确认书-v3.html（预览）']);
    await page.screenshot({ path: `${artifact}owner-tabs.png` });
    await page.getByRole('button', { name: '关闭 心灯-确认书-v3.html' }).click();
    await largeFrame.waitFor({ state: 'detached' });
    await page.getByText('正文第一行').waitFor();
    await page.getByRole('button', { name: '关闭 README.md' }).click();
    await page.getByText('README.md  src  docs').waitFor();
    assert.deepEqual(await tabs(page), ['终端 A']);

    // Right click: download to this Mac, and Quick Look (fetched first: another computer's file).
    await row(page, '文件 README.md，单击预览，双击保持打开').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '下载到本电脑' }).click();
    await page.getByText('已下载到「下载/Panecast/README.md」').first().waitFor();
    await row(page, '文件 README.md，单击预览，双击保持打开').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '快速查看' }).click();
    await page.waitForFunction(() => window.panecastFixture.native.some(c => c.call === 'quickLook'), null, { timeout: 5000 });
    assert.deepEqual((await native(page)).filter(c => ['downloadFile', 'quickLook'].includes(c.call)).map(c => c.url ?? c.path),
      ['https://files.invalid/README.md', '/Users/qa/Library/Caches/drag-files/1/README.md']);

    // Right click: copy the path.
    await row(page, '文件 util.ts，单击预览，双击保持打开').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '复制路径' }).click();
    await page.getByText('已复制路径').waitFor();

    // The left edge makes the tree wider.
    const panel = page.locator('[aria-label="拖动调整文件栏宽度"]');
    const before = (await row(page, '折叠文件夹 src').boundingBox()).width;
    const edge = await center(panel);
    await drag(page, edge, { x: edge.x - 120, y: edge.y }, 6);
    await page.mouse.up();
    const after = (await row(page, '折叠文件夹 src').boundingBox()).width;
    assert.ok(after - before > 100, `the panel grew by ${after - before} px`);
    assert.ok(await depth('文件 util.ts，单击预览，双击保持打开') > await depth('文件 main.ts，单击预览，双击保持打开') - 1);
    await page.screenshot({ path: `${artifact}owner-wider.png` });

    await page.getByRole('button', { name: '关闭文件栏' }).first().click();
    await row(page, '折叠文件夹 src').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await page.close();
  }

  // A guest: the shared folder only.
  {
    const { page, errors } = await open(true);
    await page.getByRole('button', { name: '显示分享目录里的文件' }).click();
    await row(page, '展开文件夹 图表').waitFor();
    assert.ok(await page.getByText('叶子分享', { exact: true }).first().isVisible());
    await row(page, '展开文件夹 图表').click();
    await row(page, '文件 plot.png，单击预览，双击保持打开').waitFor();
    await page.screenshot({ path: `${artifact}guest-tree.png` });
    // A guest previews files of the shared folder: an image in place, a Word file through Quick Look.
    await row(page, '文件 plot.png，单击预览，双击保持打开').click();
    await page.locator('img[src^="data:image/png;base64,"]').first().waitFor();
    await row(page, '文件 论文.docx，单击预览，双击保持打开').click();
    await page.getByText('这类文件用「快速查看」或「打开」查看').waitFor();
    await page.screenshot({ path: `${artifact}guest-preview-document.png` });
    assert.deepEqual(await tabs(page), ['终端 A', '论文.docx（预览）']);
    await terminalTab(page).click();
    await page.waitForTimeout(450);
    await drag(page, await center(row(page, '文件 论文.docx，单击预览，双击保持打开')), await center(page.locator('#panecast-file-drop')));
    await page.mouse.up();
    await page.waitForFunction(() => window.panecastFixture.calls.some(c => JSON.stringify(c.params).includes('./论文.docx')), null, { timeout: 5000 });
    const methods = await page.evaluate(() => window.panecastFixture.calls.map(c => c.method));
    assert.ok(methods.includes('share.dir.list') && methods.includes('share.file.read'));
    assert.ok(!methods.some(m => m.startsWith('project.')), 'a guest never asks for the terminal\'s folder');
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(`file tree checks passed; screenshots in ${artifact}`);
} finally {
  await browser.close();
  server.close();
}

// The real Mac app's file-drag commands, in an isolated QA app (its own bundle
// ID; it never reads credentials or contacts a gateway). Run from the
// repository root with the Cargo bin directory on PATH:
//   node desktop/e2e/file-drag-native/verify.mjs
//
// Checks that start_file_drag runs on the main thread (it answers false, not
// an error, while no mouse button is down), refuses relative and missing
// paths, and that the page cannot ask for a file outside an absolute path.
// The drag itself needs a person's mouse: macOS starts it only while the
// button that began it is still held.
//
// Also the menu bar's status item (set_tray): shown, updated in place,
// removed and shown again without an error; the menu bar is captured to
// build/file-drag-native-qa/menu-bar.png when the system allows it.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const desktop = fileURLToPath(new URL('../../', import.meta.url));
const output = fileURLToPath(new URL('../../../build/file-drag-native-qa/', import.meta.url));
const web = join(output, 'web'); await mkdir(web, { recursive: true });
const folder = await mkdtemp(join(tmpdir(), 'panecast-drag-qa-'));
const file = join(folder, '论文 草稿.docx');
await writeFile(file, 'draft');
const reports = [];
const server = createServer(async (req, res) => {
  let body = ''; for await (const chunk of req) body += chunk;
  reports.push(JSON.parse(body));
  res.setHeader('Content-Type', 'application/json'); res.end('{}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await writeFile(join(web, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><script type="module" src="/smoke.js"></script></head><body>Checking file drag commands</body></html>');
await writeFile(join(web, 'probe.js'), "parent.postMessage({ kind: document.currentScript.dataset.kind, text: document.getElementById('x').textContent }, '*');\n");
await writeFile(join(web, 'frame.html'), '<!doctype html><p id="x">预览</p><script src="/probe.js" data-kind="self"></script>');
await writeFile(join(web, 'smoke.js'), `
const { invoke, Channel } = window.__TAURI__.core;
const outcome = async (promise) => { try { return { ok: true, value: await promise }; } catch (error) { return { ok: false, error: String(error) }; } };
const results = {
  idle: await outcome(invoke('start_file_drag', { path: ${JSON.stringify(file)} })),
  folder: await outcome(invoke('start_file_drag', { path: ${JSON.stringify(folder)} })),
  relative: await outcome(invoke('start_file_drag', { path: 'paper.docx' })),
  missing: await outcome(invoke('start_file_drag', { path: ${JSON.stringify(join(folder, 'missing.docx'))} })),
  plainLink: await outcome(invoke('fetch_drag_file', { url: 'http://example.com/a.docx', name: 'a.docx' })),
  plainDownload: await outcome(invoke('download_shared_file', { url: 'http://example.com/a.docx', name: 'a.docx' })),
  readText: await outcome(invoke('read_text_file', { path: ${JSON.stringify(file)} })),
  readRelative: await outcome(invoke('read_text_file', { path: 'a.html' })),
  quickLookMissing: await outcome(invoke('quick_look', { path: ${JSON.stringify(join(folder, 'missing.docx'))} })),
  quickLook: await outcome(invoke('quick_look', { path: ${JSON.stringify(file)} })),
  quickLookAgain: await outcome(invoke('quick_look', { path: ${JSON.stringify(file)} })),
};
// The preview's web page frame (a blob: document), under the app's real content
// security policy. Probe frames may run the app's own script, which reports
// that the document loaded; the preview's frames run none. A same-origin page
// is the control: the policy allows blob: frames only.
const violations = [];
document.addEventListener('securitypolicyviolation', event => violations.push(event.violatedDirective + ' ' + event.blockedURI));
const heard = {};
window.addEventListener('message', event => { heard[event.data.kind] = event.data.text; });
const probe = (kind) => '<p id="x">预览</p><script src="' + location.origin + '/probe.js" data-kind="' + kind + '"></script>';
const frames = {
  blob: (f) => { f.src = URL.createObjectURL(new Blob([probe('blob')], { type: 'text/html' })); },
  srcdoc: (f) => { f.srcdoc = probe('srcdoc'); },
  self: (f) => { f.src = location.origin + '/frame.html'; },
};
const made = {};
for (const [kind, set] of Object.entries(frames)) { const f = document.createElement('iframe'); set(f); document.body.appendChild(f); made[kind] = f; }
await new Promise(resolve => setTimeout(resolve, 3000));
const inside = {};
for (const [kind, f] of Object.entries(made)) {
  try { inside[kind] = { href: f.contentWindow?.location?.href ?? null, text: f.contentDocument?.body?.textContent ?? null }; }
  catch (error) { inside[kind] = { error: String(error) }; }
}
results.frame = { heard, violations, inside };
const model = (title, text) => ({ title, sections: [{ label: '等你回答（1）', items: [{ id: 't0', text }], more: null }, { label: '有新结果（0）', items: [], more: null }], empty: '没有正在运行或等你处理的终端' });
results.tray = {
  shown: await outcome(invoke('set_tray', { model: model('?1', '项目 · 终端') })),
  updated: await outcome(invoke('set_tray', { model: model('▶1 ●2 ?1', '项目 · 另一个终端') })),
  removed: await outcome(invoke('set_tray', { model: null })),
  removedAgain: await outcome(invoke('set_tray', { model: null })),
  empty: await outcome(invoke('set_tray', { model: { title: '', sections: [], empty: null } })),
  again: await outcome(invoke('set_tray', { model: model('▶1 ●2 ?1', '项目 · 终端') })),
};
await invoke('request', { id: 'drag-qa', url: 'http://127.0.0.1:${server.address().port}/v1/health', options: { method: 'POST', body: JSON.stringify(results) }, onStarted: new Channel() });
document.body.textContent = 'done';
`);
const config = join(output, 'tauri.qa.json');
await writeFile(config, JSON.stringify({ productName: 'Panecast Drag QA', identifier: 'com.nzx.panecast.drag-qa', build: { frontendDist: web } }));
async function run(command, args) {
  const child = spawn(command, args, { cwd: desktop, stdio: 'inherit' });
  assert.equal(await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); }), 0);
}
let child;
try {
  await run(process.execPath, [join(desktop, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', '--debug', '--bundles', 'app', '--config', config, '--', '--locked']);
  child = spawn(join(desktop, 'src-tauri/target/debug/bundle/macos/Panecast Drag QA.app/Contents/MacOS/panecast-desktop'), [], { stdio: 'ignore' });
  const deadline = Date.now() + 60_000;
  while (!reports.length) { assert.ok(Date.now() < deadline, 'the QA app did not report'); await new Promise(resolve => setTimeout(resolve, 100)); }
  const [result] = reports;
  await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2));
  assert.deepEqual(result.idle, { ok: true, value: false }, 'on the main thread, nothing dragged without a pressed button');
  assert.deepEqual(result.folder, { ok: true, value: false });
  assert.equal(result.relative.ok, false);
  assert.equal(result.missing.ok, false);
  assert.match(result.plainLink.error, /HTTPS/);
  assert.match(result.plainDownload.error, /HTTPS/);
  assert.deepEqual(result.readText, { ok: true, value: 'draft' });
  assert.equal(result.readRelative.ok, false);
  assert.equal(result.quickLookMissing.ok, false);
  assert.deepEqual([result.quickLook, result.quickLookAgain], [{ ok: true, value: null }, { ok: true, value: null }], 'Quick Look opens, then switches without an error');
  console.log('frames:', JSON.stringify(result.frame));
  assert.equal(result.frame.heard.blob, '预览', 'the preview\'s blob: frame loads under the app\'s content security policy');
  assert.equal(result.frame.heard.self, undefined, 'other frames stay blocked');
  for (const [step, value] of Object.entries(result.tray)) assert.deepEqual(value, { ok: true, value: null }, `menu bar status item: ${step}`);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await new Promise((resolve) => spawn('screencapture', ['-x', '-R0,0,2560,30', join(output, 'menu-bar.png')], { stdio: 'ignore' }).once('exit', resolve));
  console.log('Native file-drag commands answer as expected:', JSON.stringify(result));
} finally {
  if (child && child.exitCode === null) child.kill('SIGTERM');
  server.close();
  await rm(folder, { recursive: true, force: true });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nameMatcher, ownerSyncRoot, SyncFolder, syncDispatch, SyncWatchers, syncPath } from '../src/hub/folder-sync.mjs';

const darwin = process.platform === 'darwin';

async function setup(t, { guest = false } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'panecast-sync-home-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'project'), outside = join(home, 'secrets'), state = join(home, '.cmuxremote', 'hub', 'sync');
  await mkdir(root); await mkdir(outside); await mkdir(join(home, '.Trash'));
  await writeFile(join(outside, 'id_rsa'), 'secret');
  const folder = new SyncFolder({ root, guest, home, parts: join(state, 'parts', 'owner'), trash: join(state, 'trash') });
  return { home, root, outside, folder };
}

const at = (ms) => new Date(ms);
const b64 = (text) => Buffer.from(text).toString('base64');
const sha = (text) => createHash('sha256').update(text).digest('hex');

async function upload(folder, path, text, { expect = null, mtime = 1_700_000_000_000, chunk = 4, id = `up${Math.random().toString(36).slice(2, 12)}` } = {}) {
  const data = Buffer.from(text);
  let result;
  for (let offset = 0; offset < data.length || offset === 0; offset += chunk) {
    const slice = data.subarray(offset, offset + chunk), done = offset + chunk >= data.length;
    result = await folder.write({ path, upload_id: id, offset, data_base64: slice.toString('base64'), done, size: data.length, mtime_ms: mtime, expect });
    if (done) break;
  }
  return result;
}

test('the owner syncs folders under home, never home itself or where keys live', async (t) => {
  const { home, root } = await setup(t);
  await mkdir(join(home, '.ssh'));
  assert.equal(await ownerSyncRoot(root, home), root);
  assert.equal(await ownerSyncRoot('~/project', home), root);
  for (const path of [home, '~', '/', join(home, '.ssh'), '/etc', 'project']) {
    await assert.rejects(ownerSyncRoot(path, home), (error) => ['forbidden', 'invalid_params', 'not_found'].includes(error.code), path);
  }
  await assert.rejects(ownerSyncRoot(join(home, 'missing'), home), { code: 'not_found' });
});

test('paths are relative, without dot parts; a guest cannot name hidden ones', () => {
  assert.deepEqual(syncPath('a/b.txt', false), ['a', 'b.txt']);
  assert.deepEqual(syncPath('.env', false), ['.env']);
  for (const path of ['', '/etc/passwd', 'a/../b', 'a//b', './a', '.panecast-sync-x.tmp']) assert.throws(() => syncPath(path, false), path);
  assert.throws(() => syncPath('.claude/settings.json', true), { code: 'forbidden' });
  assert.throws(() => syncPath('docs/.git/config', true), { code: 'forbidden' });
});

test('excluded names match any folder level, with * and ?', () => {
  const excluded = nameMatcher(['node_modules', '*.tmp', '~$*', 'a?c']);
  assert.ok(excluded('node_modules') && excluded('x.tmp') && excluded('~$report.docx') && excluded('abc'));
  assert.ok(!excluded('node_modules2') && !excluded('xtmp') && !excluded('abbc'));
  assert.throws(() => nameMatcher(['a/b']), { code: 'invalid_params' });
});

test('a scan lists files and folders, leaving out links, excluded names and its own temp files', async (t) => {
  const { root, outside, folder } = await setup(t);
  await mkdir(join(root, 'docs')); await mkdir(join(root, 'node_modules'));
  await writeFile(join(root, 'docs', 'a.md'), 'hello');
  await writeFile(join(root, 'node_modules', 'x.js'), 'x');
  await writeFile(join(root, 'run.sh'), '#!/bin/sh', { mode: 0o755 });
  await writeFile(join(root, '.env'), 'A=1');
  await writeFile(join(root, '.panecast-sync-abc.tmp'), 'half');
  await symlink(outside, join(root, 'linked-folder'));
  await symlink(join(outside, 'id_rsa'), join(root, 'key'));
  await utimes(join(root, 'docs', 'a.md'), at(1_600_000_000_000), at(1_600_000_000_000));
  const { entries, truncated } = await folder.scan({ exclude: ['node_modules'] });
  assert.equal(truncated, false);
  // Links are listed as links (so the app never takes them for deleted files), never followed.
  assert.deepEqual(entries.map((e) => e.path).sort(), ['.env', 'docs', 'docs/a.md', 'key', 'linked-folder', 'run.sh']);
  assert.deepEqual(entries.filter((e) => e.link).map((e) => e.path).sort(), ['key', 'linked-folder']);
  assert.deepEqual(entries.find((e) => e.path === 'docs/a.md'), { path: 'docs/a.md', size: 5, mtime_ms: 1_600_000_000_000 });
  assert.equal(entries.find((e) => e.path === 'run.sh').exec, true);
  assert.deepEqual(entries.find((e) => e.path === 'docs'), { path: 'docs', dir: true });
});

test('a file comes over in chunks and takes its place only if nothing changed there', async (t) => {
  const { root, folder } = await setup(t);
  const placed = await upload(folder, 'notes/today.md', 'first version', { mtime: 1_700_000_000_000 });
  assert.deepEqual(placed, { size: 13, mtime_ms: 1_700_000_000_000 });
  assert.equal(await readFile(join(root, 'notes', 'today.md'), 'utf8'), 'first version');
  // Nothing new may land on an existing file, and a replacement needs what it replaces.
  await assert.rejects(upload(folder, 'notes/today.md', 'other'), { code: 'sync_conflict' });
  await assert.rejects(upload(folder, 'notes/today.md', 'other', { expect: { size: 13, mtime_ms: 1 } }), { code: 'sync_conflict' });
  const replaced = await upload(folder, 'notes/today.md', 'second', { expect: placed, mtime: 1_700_000_001_000 });
  assert.deepEqual(replaced, { size: 6, mtime_ms: 1_700_000_001_000 });
  assert.equal(await readFile(join(root, 'notes', 'today.md'), 'utf8'), 'second');
  // A file deleted meanwhile is not brought back by a replacement.
  await rm(join(root, 'notes', 'today.md'));
  await assert.rejects(upload(folder, 'notes/today.md', 'third', { expect: replaced }), { code: 'sync_conflict' });
  // No temp files or chunks are left behind.
  assert.deepEqual(await readdir(join(root, 'notes')), []);
  assert.deepEqual(await readdir(folder.parts), []);
});

test('reading in chunks checks the file is still the one listed', async (t) => {
  const { root, folder } = await setup(t);
  await writeFile(join(root, 'data.txt'), 'abcdefghij');
  const info = await stat(join(root, 'data.txt'));
  const expect = { size: 10, mtime_ms: Math.floor(info.mtimeMs) };
  const first = await folder.read('data.txt', { offset: 0, length: 4, expect });
  assert.equal(Buffer.from(first.data_base64, 'base64').toString(), 'abcd');
  assert.equal(first.done, false);
  const last = await folder.read('data.txt', { offset: 8, length: 4, expect });
  assert.equal(Buffer.from(last.data_base64, 'base64').toString(), 'ij');
  assert.equal(last.done, true);
  await assert.rejects(folder.read('data.txt', { offset: 0, length: 4, expect: { size: 10, mtime_ms: 5 } }), { code: 'sync_conflict' });
  assert.equal((await folder.hash('data.txt', expect)).sha256, sha('abcdefghij'));
});

test('a deleted file goes to the Trash, only if it is still the one listed', async (t) => {
  const { home, root, folder } = await setup(t);
  await mkdir(join(root, 'old'));
  await writeFile(join(root, 'old', 'draft.md'), 'draft');
  const info = await stat(join(root, 'old', 'draft.md'));
  await assert.rejects(folder.remove('old/draft.md', { expect: { size: 5, mtime_ms: 1 } }), { code: 'sync_conflict' });
  const removed = await folder.remove('old/draft.md', { expect: { size: 5, mtime_ms: Math.floor(info.mtimeMs) } });
  assert.deepEqual(removed, { removed: true, trash: 'trash' });
  assert.equal(await readFile(join(home, '.Trash', 'draft.md'), 'utf8'), 'draft');
  assert.deepEqual(await folder.remove('old/draft.md', { expect: { size: 5, mtime_ms: 1 } }), { gone: true });
  // A second file of the same name gets a new name in the Trash.
  await writeFile(join(root, 'old', 'draft.md'), 'again');
  const again = await stat(join(root, 'old', 'draft.md'));
  await folder.remove('old/draft.md', { expect: { size: 5, mtime_ms: Math.floor(again.mtimeMs) } });
  assert.equal((await readdir(join(home, '.Trash'))).length, 2);
  // Folders go only when empty (a .DS_Store does not count).
  await writeFile(join(root, 'old', '.DS_Store'), '');
  assert.deepEqual(await folder.remove('old', { dir: true }), { removed: true });
  await mkdir(join(root, 'kept')); await writeFile(join(root, 'kept', 'new.md'), 'new');
  assert.deepEqual(await folder.remove('kept', { dir: true }), { kept: true });
});

test('where the Trash refuses, files go to the gateway\'s own trash folder', async (t) => {
  const { root, folder } = await setup(t);
  folder.home = join(root, 'no-home-here');
  await writeFile(join(root, 'x.txt'), 'x');
  const info = await stat(join(root, 'x.txt'));
  const removed = await folder.remove('x.txt', { expect: { size: 1, mtime_ms: Math.floor(info.mtimeMs) } });
  assert.equal(removed.trash, 'gateway');
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(await readFile(join(folder.trash, day, 'x.txt'), 'utf8'), 'x');
});

test('a guest never reads, writes or deletes through a link, nor hard-linked or hidden files', { skip: !darwin }, async (t) => {
  const { root, outside, folder } = await setup(t, { guest: true });
  await symlink(outside, join(root, 'escape'));
  await mkdir(join(root, 'real'));
  await link(join(outside, 'id_rsa'), join(root, 'real', 'hard'));
  await mkdir(join(root, '.claude')); await writeFile(join(root, '.claude', 'settings.json'), '{}');
  const { entries } = await folder.scan();
  assert.deepEqual(entries.map((e) => [e.path, e.linked === true, e.link === true]).sort(), [['escape', false, true], ['real', false, false], ['real/hard', true, false]]);
  const secret = await stat(join(outside, 'id_rsa'));
  const expect = { size: secret.size, mtime_ms: Math.floor(secret.mtimeMs) };
  await assert.rejects(folder.read('escape/id_rsa', { expect }), { code: 'forbidden' });
  await assert.rejects(folder.read('real/hard', { expect }), { code: 'forbidden' });
  await assert.rejects(upload(folder, 'escape/id_rsa', 'pwned', { expect }), { code: 'forbidden' });
  await assert.rejects(upload(folder, 'escape/new_key', 'pwned'), { code: 'forbidden' });
  await assert.rejects(folder.remove('escape/id_rsa', { expect }), { code: 'forbidden' });
  await assert.rejects(folder.remove('real/hard', { expect }), { code: 'forbidden' });
  await assert.rejects(upload(folder, '.claude/settings.json', '{"sandbox":false}'), { code: 'forbidden' });
  assert.equal(await readFile(join(outside, 'id_rsa'), 'utf8'), 'secret');
  assert.deepEqual((await readdir(outside)).sort(), ['id_rsa']);
  assert.equal(await readFile(join(root, '.claude', 'settings.json'), 'utf8'), '{}');
  // An ordinary file still syncs.
  assert.equal((await upload(folder, 'real/notes.md', 'ok')).size, 2);
});

test('a scan answers "unchanged" while the folder has not changed', async (t) => {
  const { root, folder } = await setup(t);
  const watchers = new SyncWatchers();
  t.after(() => watchers.dispose());
  await writeFile(join(root, 'a.txt'), 'a');
  const first = await syncDispatch('sync.scan', {}, folder, { watchers });
  assert.ok(first.token && first.entries.length === 1);
  const again = await syncDispatch('sync.scan', { since: first.token }, folder, { watchers });
  assert.deepEqual(again, { root, token: first.token, unchanged: true });
  await writeFile(join(root, 'b.txt'), 'b');
  let changed;
  for (let i = 0; i < 50 && !changed?.entries; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    changed = await syncDispatch('sync.scan', { since: first.token }, folder, { watchers });
  }
  assert.deepEqual(changed.entries.map((e) => e.path).sort(), ['a.txt', 'b.txt']);
});

test('a folder that became a file is a conflict, not a crash', async (t) => {
  const { root, folder } = await setup(t);
  await writeFile(join(root, 'docs'), 'a file');
  await assert.rejects(upload(folder, 'docs/a.md', 'x'), { code: 'sync_conflict' });
  assert.equal((await lstat(join(root, 'docs'))).isFile(), true);
});

test('a copy that does not know the permissions keeps the ones the file has', async (t) => {
  const { root, folder } = await setup(t);
  await writeFile(join(root, 'run.sh'), '#!/bin/sh', { mode: 0o755 });
  const info = await stat(join(root, 'run.sh'));
  const data = Buffer.from('#!/bin/sh\necho 2');
  await folder.write({ path: 'run.sh', upload_id: 'keep-mode-1', offset: 0, data_base64: data.toString('base64'), done: true, size: data.length, mtime_ms: 1_700_000_000_000,
    exec: null, expect: { size: info.size, mtime_ms: Math.floor(info.mtimeMs) } });
  assert.equal((await stat(join(root, 'run.sh'))).mode & 0o777, 0o755);
});

test('a worker call that hangs ends the worker, and the next call gets a new one', async (t) => {
  const { root } = await setup(t);
  const { SyncWorker } = await import('../src/hub/folder-sync.mjs');
  const worker = new SyncWorker({ timeoutMs: 200 });
  t.after(() => worker.dispose());
  // A request the worker never answers: an unknown operation is answered, so stop the child from reading instead.
  worker.start().kill('SIGSTOP');
  await assert.rejects(worker.call('scan', { root, guest: false, exclude: [] }), { code: 'sync_failed' });
  const listed = await worker.call('scan', { root, guest: false, exclude: [] });
  assert.deepEqual(listed, { entries: [], truncated: false });
});

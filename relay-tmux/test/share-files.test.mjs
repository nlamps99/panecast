import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listShareDirectory, listShareFiles, MAX_READ_BYTES, readShareFile, mimeFor, openInside, ShareFileLinks, uploadName } from '../src/hub/share-files.mjs';

async function folder(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'panecast-share-files-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'panecast-outside-')));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'id_rsa'), 'secret');
  return { root, outside };
}

test('the listing is newest first and leaves out hidden folders and links', async (t) => {
  const { root, outside } = await folder(t);
  await mkdir(join(root, 'figures'));
  await writeFile(join(root, 'old.tex'), 'a');
  await writeFile(join(root, 'figures', 'plot.png'), 'b');
  await utimes(join(root, 'old.tex'), new Date(1_000_000), new Date(1_000_000));
  await mkdir(join(root, '.claude')); await writeFile(join(root, '.claude', 'x.json'), '{}');
  await mkdir(join(root, 'node_modules')); await writeFile(join(root, 'node_modules', 'x.js'), '');
  await symlink(join(outside, 'id_rsa'), join(root, 'key.txt'));
  await symlink(outside, join(root, 'home'));
  const { files } = await listShareFiles(root);
  assert.deepEqual(files.map((f) => f.path), ['figures/plot.png', 'old.tex']);
  assert.equal(files[0].name, 'plot.png');
});

test('only regular files inside the directory open', async (t) => {
  const { root, outside } = await folder(t);
  await writeFile(join(root, 'paper.docx'), 'paper');
  await symlink(join(outside, 'id_rsa'), join(root, 'key.txt'));
  await symlink(outside, join(root, 'home'));
  await link(join(outside, 'id_rsa'), join(root, 'copy.txt'));
  await mkdir(join(root, '.git')); await writeFile(join(root, '.git', 'config'), 'x');
  execFileSync('mkfifo', [join(root, 'pipe.docx')]);
  const opened = await openInside(root, join(root, 'paper.docx'));
  assert.equal(opened.path, 'paper.docx');
  await opened.handle.close();
  for (const path of ['key.txt', 'home/id_rsa', 'copy.txt', '.git/config', '../x', join(outside, 'id_rsa'), '/etc/hosts']) {
    await assert.rejects(openInside(root, path), (error) => ['forbidden', 'not_found'].includes(error.code), path);
  }
  await assert.rejects(openInside(root, 'pipe.docx'), { code: 'invalid_params' }, 'a FIFO neither opens nor blocks');
  await assert.rejects(openInside(root, 'missing.docx'), { code: 'not_found' });
});

test('a folder lists folders first and refuses any way out of the directory', async (t) => {
  const { root, outside } = await folder(t);
  await mkdir(join(root, 'b-figures')); await writeFile(join(root, 'b-figures', 'plot.png'), 'png');
  await mkdir(join(root, 'a-data'));
  await writeFile(join(root, 'paper 10.tex'), 'ten'); await writeFile(join(root, 'paper 9.tex'), 'nine');
  await mkdir(join(root, '.claude')); await writeFile(join(root, '.env'), 'x');
  await mkdir(join(root, 'node_modules'));
  await symlink(join(outside, 'id_rsa'), join(root, 'key.txt'));
  await symlink(outside, join(root, 'home'));
  await symlink(join(root, 'b-figures'), join(root, 'figures-link'));
  const top = await listShareDirectory(root);
  assert.deepEqual(top.entries.map((e) => e.name), ['a-data', 'b-figures', 'paper 9.tex', 'paper 10.tex'], 'folders first, numbers in order; no hidden entries or links');
  assert.deepEqual(top.entries[3], { name: 'paper 10.tex', directory: false, size: 3, mtime_ms: top.entries[3].mtime_ms });
  assert.equal(top.path, '');
  const sub = await listShareDirectory(root, 'b-figures/');
  assert.deepEqual([sub.path, sub.entries.map((e) => e.name)], ['b-figures', ['plot.png']]);
  for (const path of ['home', 'figures-link', '.claude', 'node_modules', '..', 'b-figures/../..', outside, 'key.txt', 'paper 9.tex', 'a\\b']) {
    await assert.rejects(listShareDirectory(root, path), (error) => ['forbidden', 'not_found', 'invalid_params'].includes(error.code), path);
  }
  await assert.rejects(listShareDirectory(root, 'missing'), { code: 'not_found' });
});

test('the owner may take hidden and hard-linked files of the folder, but nothing outside it', async (t) => {
  const { root, outside } = await folder(t);
  await mkdir(join(root, '.config')); await writeFile(join(root, '.config', 'a.json'), '{}');
  await link(join(outside, 'id_rsa'), join(root, 'copy.txt'));
  await symlink(join(outside, 'id_rsa'), join(root, 'key.txt'));
  for (const path of ['.config/a.json', 'copy.txt']) {
    const opened = await openInside(root, path, { owner: true });
    await opened.handle.close();
    await assert.rejects(openInside(root, path), { code: 'forbidden' }, `a guest still may not take ${path}`);
  }
  for (const path of ['key.txt', '../x', join(outside, 'id_rsa')]) {
    await assert.rejects(openInside(root, path, { owner: true }), (error) => ['forbidden', 'not_found'].includes(error.code), path);
  }
});

test('a preview reads text, images and other small files of the directory, and nothing outside it', async (t) => {
  const { root, outside } = await folder(t);
  await writeFile(join(root, '笔记.md'), '# 标题\n正文');
  await writeFile(join(root, 'plot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  await writeFile(join(root, 'big.bin'), Buffer.alloc(MAX_READ_BYTES + 1));
  await symlink(join(outside, 'id_rsa'), join(root, 'key.txt'));
  await link(join(outside, 'id_rsa'), join(root, 'copy.txt'));
  const text = await readShareFile(root, '笔记.md');
  assert.deepEqual([text.name, text.mime_type, text.text], ['笔记.md', 'text/plain', '# 标题\n正文']);
  const image = await readShareFile(root, 'plot.png');
  assert.deepEqual([image.mime_type, image.text, Buffer.from(image.data_base64, 'base64').length], ['image/png', undefined, 7]);
  await assert.rejects(readShareFile(root, 'big.bin'), { code: 'too_large' });
  for (const path of ['key.txt', 'copy.txt', '../x', join(outside, 'id_rsa')]) {
    await assert.rejects(readShareFile(root, path), (error) => ['forbidden', 'not_found'].includes(error.code), path);
  }
});

test('a link is uploaded once per file version and reused', async (t) => {
  const { root } = await folder(t);
  await writeFile(join(root, '论文.docx'), 'paper v1');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/v1/relay/files')) {
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify({ upload_url: `https://files.example/put/${calls.length}`, download_url: `https://files.example/get/${calls.length}/${body.name}`,
        expires_at: new Date(Date.now() + 3_600_000).toISOString() }), { status: 201 });
    }
    return new Response('{}', { status: 201 });
  };
  const links = new ShareFileLinks({ url: 'https://broker.example/cmux-remote', relay_id: 'home', relay_token: 'relay-secret' }, { fetch: fetchImpl });
  const [a, b] = await Promise.all([links.link(root, '论文.docx'), links.link(root, '论文.docx')]);
  assert.equal(a.url, b.url, 'concurrent requests share one upload');
  assert.equal(calls.length, 2, 'one ticket and one upload');
  const ticket = JSON.parse(calls[0].init.body);
  assert.deepEqual(ticket, { name: '论文.docx', type: mimeFor('x.docx'), size: 8, sha256: createHash('sha256').update('paper v1').digest('hex') });
  assert.equal(calls[0].init.headers.authorization, 'Bearer relay-secret');
  assert.match(calls[0].url, /\/cmux-remote\/v1\/relay\/files\?relay_id=home$/);
  assert.equal(Buffer.from(calls[1].init.body).toString(), 'paper v1');
  assert.equal((await links.link(root, '论文.docx')).url, a.url, 'an unchanged file is not uploaded again');
  await writeFile(join(root, '论文.docx'), 'paper version 2');
  const changed = await links.link(root, '论文.docx');
  assert.notEqual(changed.url, a.url);
  assert.equal(changed.size, 15);
});

test('broker answers become messages for the guest', async (t) => {
  const { root } = await folder(t);
  await writeFile(join(root, 'a.pdf'), 'x');
  const respond = (status, body = {}) => new ShareFileLinks({ url: 'https://b.example', relay_id: 'r', relay_token: 't' },
    { fetch: async () => new Response(JSON.stringify(body), { status }) });
  await assert.rejects(respond(404).link(root, 'a.pdf'), { code: 'file_links_unavailable' });
  await assert.rejects(respond(429).link(root, 'a.pdf'), { code: 'busy' });
  await assert.rejects(respond(201, { upload_url: 'http://evil.example/x', download_url: 'https://x', expires_at: '' }).link(root, 'a.pdf'), { code: 'file_link_failed' });
  const small = new ShareFileLinks({ url: 'https://b.example', relay_id: 'r', relay_token: 't' }, { maxBytes: 0, fetch: async () => assert.fail('no request') });
  await assert.rejects(small.link(root, 'a.pdf'), { code: 'too_large' });
});

test('upload names stay in the directory and avoid the input filter', () => {
  assert.equal(uploadName('../../.ssh/authorized_keys'), 'authorized_keys');
  assert.equal(uploadName('报告!最终.docx'), '报告！最终.docx');
  assert.equal(uploadName('..'), '附件');
  assert.equal(uploadName('a\nb.txt'), 'ab.txt');
  assert.equal(mimeFor('A.PDF'), 'application/pdf');
  assert.equal(mimeFor('main.tex'), 'text/plain');
  assert.equal(mimeFor('run.command'), 'application/octet-stream');
});

test('a guest upload lands as a new file', async (t) => {
  const { root } = await folder(t);
  const { saveUpload } = await import('../src/hub/share-files.mjs');
  const saved = await saveUpload(root, 'a.txt', Buffer.from('one'));
  const again = await saveUpload(root, 'a.txt', Buffer.from('two'));
  assert.deepEqual([saved.filename, again.filename], ['a.txt', 'a (2).txt']);
  assert.equal(await readFile(saved.path, 'utf8'), 'one');
});

test('a path printed from a subfolder is found there, the newest if several', async (t) => {
  const { root, outside } = await folder(t);
  await mkdir(join(root, '请确认您是本人_公众号版'));
  await writeFile(join(root, '请确认您是本人_公众号版', '第一篇_四个人.html'), '<h1>第一篇</h1>');
  const read = await readShareFile(root, './第一篇_四个人.html');
  assert.equal(read.path, '请确认您是本人_公众号版/第一篇_四个人.html');
  assert.equal(read.text, '<h1>第一篇</h1>');
  // Where the path itself leads wins; among several elsewhere, the newest.
  await mkdir(join(root, 'old')); await writeFile(join(root, 'old', 'draft.md'), 'old');
  await mkdir(join(root, 'new')); await writeFile(join(root, 'new', 'draft.md'), 'new');
  await utimes(join(root, 'old', 'draft.md'), new Date(1_000_000), new Date(1_000_000));
  assert.equal((await readShareFile(root, 'draft.md')).text, 'new');
  await writeFile(join(root, 'draft.md'), 'top');
  assert.equal((await readShareFile(root, './draft.md')).text, 'top');
  // Never through links or hidden folders, never outside, never for absolute paths.
  await writeFile(join(outside, 'secret.md'), 'secret');
  await symlink(outside, join(root, 'home'));
  await mkdir(join(root, '.claude')); await writeFile(join(root, '.claude', 'hidden.md'), 'hidden');
  await assert.rejects(readShareFile(root, 'secret.md'), { code: 'not_found' });
  await assert.rejects(readShareFile(root, 'hidden.md'), { code: 'not_found' });
  await assert.rejects(readShareFile(root, '../secret.md'), (error) => ['not_found', 'forbidden'].includes(error.code));
});

test('a printed relative path is taken from where the agent was working, inside the share only', async (t) => {
  const { root, outside } = await folder(t);
  await mkdir(join(root, 'a')); await mkdir(join(root, 'b'));
  await writeFile(join(root, 'a', 'note.md'), 'from a');
  await writeFile(join(root, 'b', 'note.md'), 'from b, newer');
  await writeFile(join(root, 'top.md'), 'top');
  await writeFile(join(outside, 'note.md'), 'outside');
  // The agent was last in a/: its note, not the newest one elsewhere.
  assert.equal((await readShareFile(root, './note.md', { folders: [join(root, 'a'), join(root, 'b')] })).text, 'from a');
  // ../ from there, still inside.
  assert.equal((await readShareFile(root, '../top.md', { folders: [join(root, 'a')] })).text, 'top');
  // A folder outside the share is not followed for a guest; the owner may.
  assert.equal((await readShareFile(root, 'note.md', { folders: [outside] })).text, 'from b, newer');
  assert.equal((await readShareFile(root, 'note.md', { folders: [outside], owner: true })).text, 'outside');
  await assert.rejects(readShareFile(root, '../id_rsa', { folders: [root] }), (error) => ['not_found', 'forbidden'].includes(error.code));
});

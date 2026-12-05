import type { ConnectionStatus } from '../../protocol/connection';
import type { PushFrame } from '../../protocol/frames';
import { FileTreeStore, foldersFromFlat, parseFolder, projectSource, shareSource, treeRows } from '../fileTree';
import type { RpcChannel } from '../terminalSession';

type Handler = (method: string, params: Record<string, unknown>) => unknown;
class FakeChannel implements RpcChannel {
  isOpen = true;
  calls: { method: string; params: Record<string, unknown> }[] = [];
  constructor(private handler: Handler) {}
  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    return await this.handler(method, params) as T;
  }
  onPush(_listener: (frame: PushFrame) => void) { return () => {}; }
  onStatus(_listener: (status: ConnectionStatus) => void) { return () => {}; }
}
const rpcError = (code: string) => Object.assign(new Error(code), { code });
const target = { workspaceId: 'w', surfaceId: 's' };

describe('file tree replies', () => {
  it('puts folders first in natural order and drops names that would leave the folder', () => {
    const folder = parseFolder({ root: '/Users/me/paper', entries: [
      { name: 'paper 10.tex', directory: false, size: 3 }, { name: 'figs', directory: true }, { name: 'paper 9.tex', size: 1, mtime_ms: 5 },
      { name: '../x' }, { name: '..' }, { name: '' }, { name: 7 },
    ], truncated: true }, 'src');
    expect(folder.entries.map((e) => [e.path, e.directory])).toEqual([['src/figs', true], ['src/paper 9.tex', false], ['src/paper 10.tex', false]]);
    expect(folder.entries[1]).toEqual({ name: 'paper 9.tex', path: 'src/paper 9.tex', directory: false, size: 1, mtimeMs: 5 });
    expect([folder.truncated, folder.root]).toEqual([true, '/Users/me/paper']);
    expect(parseFolder({ root: 'relative', entries: [] }, '').root).toBeUndefined();
    expect(() => parseFolder({}, '')).toThrow();
  });

  it('builds folders from an older gateway\'s flat list', () => {
    const folders = foldersFromFlat({ files: [
      { path: 'out/图/a.png', size: 2, mtime_ms: 9 }, { path: 'paper.docx', size: 1 }, { path: 'out/b.pdf', size: 3 }, { path: '../escape' }, { path: 5 },
    ] });
    expect(folders.get('')!.entries.map((e) => e.name)).toEqual(['out', 'paper.docx']);
    expect(folders.get('out')!.entries.map((e) => [e.path, e.directory])).toEqual([['out/图', true], ['out/b.pdf', false]]);
    expect(folders.get('out/图')!.entries[0]).toEqual({ name: 'a.png', path: 'out/图/a.png', directory: false, size: 2, mtimeMs: 9 });
    expect(folders.has('..')).toBe(false);
  });
});

describe('sources', () => {
  it('reads the terminal\'s folder and asks for links by terminal', async () => {
    const channel = new FakeChannel((method) => method === 'project.list' ? { root: '/r', path: '', entries: [] } : { url: 'https://f/x', name: 'x', size: 1 });
    const source = projectSource(channel, target);
    await source.list('src');
    await source.link('src/a.ts');
    expect(channel.calls).toEqual([
      { method: 'project.list', params: { workspace_id: 'w', surface_id: 's', path: 'src' } },
      { method: 'project.file.link', params: { workspace_id: 'w', surface_id: 's', path: 'src/a.ts' } },
    ]);
  });

  it('a guest reads one shared folder at a time, and never project.*', async () => {
    const channel = new FakeChannel((method, params) => method === 'share.dir.list' ? { path: params.path, entries: [{ name: 'a.pdf', directory: false, size: 1 }] } : { url: 'https://f/a', name: 'a.pdf' });
    const source = shareSource(channel);
    expect((await source.list('')).entries.map((e) => e.path)).toEqual(['a.pdf']);
    await source.link('a.pdf');
    expect(channel.calls.map((c) => c.method)).toEqual(['share.dir.list', 'share.file.link']);
  });

  it('a guest of an older gateway gets folders from the flat list, asked for once', async () => {
    const channel = new FakeChannel((method) => {
      if (method === 'share.dir.list') throw rpcError('forbidden');
      return { files: [{ path: 'out/a.pdf', size: 1, mtime_ms: 1 }] };
    });
    const source = shareSource(channel);
    expect((await source.list('')).entries.map((e) => e.path)).toEqual(['out']);
    expect((await source.list('out')).entries.map((e) => e.path)).toEqual(['out/a.pdf']);
    expect((await source.list('missing')).entries).toEqual([]);
    expect(channel.calls.map((c) => c.method)).toEqual(['share.dir.list', 'share.files.list']);
  });

  it('other failures of the folder listing are not taken for an older gateway', async () => {
    let fail = true;
    const channel = new FakeChannel(() => { if (fail) throw rpcError('not_found'); return { entries: [] }; });
    const source = shareSource(channel);
    await expect(source.list('gone')).rejects.toMatchObject({ code: 'not_found' });
    fail = false;
    await source.list('');
    expect(channel.calls.map((c) => c.method)).toEqual(['share.dir.list', 'share.dir.list']);
  });
});

describe('FileTreeStore', () => {
  const listing: Record<string, { name: string; directory?: boolean }[]> = {
    '': [{ name: 'src', directory: true }, { name: 'README.md' }],
    src: [{ name: 'lib', directory: true }, { name: 'main.ts' }],
    'src/lib': [],
  };
  const make = (root = { value: '/home/me/app' }) => {
    const channel = new FakeChannel((_method, params) => {
      const entries = listing[params.path as string];
      if (!entries) throw rpcError('not_found');
      return { root: root.value, path: params.path, entries };
    });
    return { channel, store: new FileTreeStore(projectSource(channel, target)), root };
  };

  it('opens folders in place and lists their entries beneath them', async () => {
    const { store, channel } = make();
    await store.load();
    expect(store.getState().root).toBe('/home/me/app');
    store.toggle('src');
    expect(treeRows(store.getState()).map((r) => r.kind === 'entry' ? r.entry.path : r.text)).toEqual(['src', '正在读取…', 'README.md']);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    store.toggle('src/lib');
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    const rows = treeRows(store.getState());
    expect(rows.map((r) => [r.kind === 'entry' ? r.entry.path : r.text, r.depth])).toEqual([['src', 0], ['src/lib', 1], ['空文件夹', 2], ['src/main.ts', 1], ['README.md', 0]]);
    store.toggle('src');
    expect(treeRows(store.getState()).map((r) => r.kind === 'entry' && r.entry.path)).toEqual(['src', 'README.md']);
    expect(store.absolutePath('src/main.ts')).toBe('/home/me/app/src/main.ts');
    // Closing and reopening a folder does not read it again.
    const reads = channel.calls.length;
    store.toggle('src');
    expect(channel.calls.length).toBe(reads);
  });

  it('refreshes the root and every shown folder, and starts over when the terminal moves', async () => {
    const { store, channel, root } = make();
    await store.load();
    store.toggle('src');
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    channel.calls.length = 0;
    await store.refresh();
    expect(channel.calls.map((c) => c.params.path)).toEqual(['', 'src']);
    root.value = '/home/me/other';
    await store.refresh();
    expect(store.getState().root).toBe('/home/me/other');
    expect(store.getState().expanded).toEqual({});
  });

  it('a folder deleted while open closes quietly; other errors are shown on its line', async () => {
    const { store } = make();
    await store.load();
    listing.gone = [];
    store.toggle('gone');
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    delete listing.gone;
    await store.load('gone');
    expect(store.getState().expanded.gone).toBeUndefined();
    const failing = new FileTreeStore({ kind: 'share', list: async () => { throw rpcError('busy'); }, link: async () => { throw new Error('x'); } });
    await failing.load();
    expect(treeRows(failing.getState())[0]).toMatchObject({ kind: 'note', error: true });
  });

  it('reuses a fetched copy for a short while, and none from the folder the terminal left', async () => {
    const { store, root } = make();
    await store.load();
    store.keepCopy('README.md\n120\n', '/cache/1/README.md', 1000);
    expect(store.fetchedCopy('README.md\n120\n', 61_000)).toBe('/cache/1/README.md');
    expect(store.fetchedCopy('README.md\n120\n', 200_000)).toBeNull();
    store.keepCopy('README.md\n120\n', '/cache/1/README.md');
    root.value = '/elsewhere';
    await store.load();
    expect(store.fetchedCopy('README.md\n120\n')).toBeNull();
  });

  it('says so when the computer cannot list files for this tree', async () => {
    const store = new FileTreeStore({ kind: 'share', list: async () => { throw rpcError('method_not_found'); }, link: async () => { throw new Error('x'); } });
    await store.load();
    expect(store.getState().unavailable).toMatch(/升级/);
  });
});

import type { ConnectionStatus } from '../../protocol/connection';
import type { PushFrame } from '../../protocol/frames';
import { flatListing, linksUnavailable, parseListing, previewsAsText, ProjectFileSource, RemoteFilesStore, ShareFileSource, type Puller, type RemoteEntry } from '../remoteFiles';
import { RpcCallError } from '../../protocol/connection';
import type { RpcChannel } from '../terminalSession';

type Handler = (params: Record<string, unknown>) => unknown;
class FakeChannel implements RpcChannel {
  isOpen = true;
  calls: { method: string; params?: Record<string, unknown> }[] = [];
  constructor(private readonly handlers: Record<string, Handler>) {}
  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    const handler = this.handlers[method];
    if (!handler) throw new RpcCallError('method_not_found', '统一网关不支持这个操作');
    return await handler(params) as T;
  }
  onPush(_listener: (frame: PushFrame) => void) { return () => {}; }
  onStatus(_listener: (status: ConnectionStatus) => void) { return () => {}; }
}

const target = { workspaceId: 'cmux:w1', surfaceId: 'cmux:s1' };
const link = (name: string, size = 10) => ({ url: `https://files.example/o/${name}?t=1`, name, size, type: 'application/pdf', expires_at: '2026-12-05T10:00:00Z' });
const entry = (path: string, size = 10, directory = false): RemoteEntry => ({ name: path.split('/').pop()!, path, size, directory, mtimeMs: null });

function puller() {
  const pulled: string[] = [];
  const value: Puller & { pulled: string[] } = {
    pulled,
    link: async (l, options) => { options.onProgress(5, 10); pulled.push(`link:${l.url}`); return `已取回 ${l.name}`; },
    data: async (file) => { pulled.push(`data:${file.name}`); return `已取回 ${file.name}`; },
  };
  return value;
}

describe('listings', () => {
  it('puts folders first and drops names that could leave the folder', () => {
    const listing = parseListing({ root: '/Users/me/app', path: 'src', truncated: false, entries: [
      { name: 'b.ts', directory: false, size: 3 }, { name: 'ui', directory: true }, { name: 'a10.ts', size: 1 }, { name: 'a9.ts', size: 1, mtime_ms: 7 },
      { name: '..', directory: true }, { name: 'x/y', size: 1 }, { name: '', size: 1 }, { size: 1 },
    ] }, 'src');
    expect(listing.root).toBe('/Users/me/app');
    expect(listing.entries.map((e) => e.path)).toEqual(['src/ui', 'src/a9.ts', 'src/a10.ts', 'src/b.ts']);
    expect(listing.entries[0]).toEqual({ name: 'ui', path: 'src/ui', directory: true, size: 0, mtimeMs: null });
    expect(listing.entries[1].mtimeMs).toBe(7);
    expect(() => parseListing({}, '')).toThrow('目录格式不正确');
  });

  it('shows an older shared computer’s newest files by their path', () => {
    const listing = flatListing({ files: [{ path: 'out/论文.docx', name: '论文.docx', size: 9, mtime_ms: 3 }, { path: 4 }], truncated: true });
    expect(listing).toEqual({ root: null, path: '', flat: true, truncated: true,
      entries: [{ name: 'out/论文.docx', path: 'out/论文.docx', directory: false, size: 9, mtimeMs: 3 }] });
  });

  it('shows small text files here and sends everything else to the viewer', () => {
    expect(previewsAsText(entry('a/README'))).toBe(true);
    expect(previewsAsText(entry('main.py'))).toBe(true);
    expect(previewsAsText(entry('big.log', 600 * 1024))).toBe(false);
    expect(previewsAsText(entry('论文.docx'))).toBe(false);
    expect(previewsAsText(entry('photo.png'))).toBe(false);
  });

  it('knows when a computer cannot hand out links', () => {
    expect(linksUnavailable(new RpcCallError('method_not_found', 'x'))).toBe(true);
    expect(linksUnavailable(new RpcCallError('file_links_unavailable', 'x'))).toBe(true);
    expect(linksUnavailable(new RpcCallError('internal_error', '不支持这个项目操作'))).toBe(true);
    expect(linksUnavailable(new RpcCallError('too_large', 'x'))).toBe(false);
    expect(linksUnavailable(new RpcCallError('forbidden', 'x'))).toBe(false);
  });
});

describe('the owner’s terminal folder', () => {
  it('lists the terminal’s folder and pulls a file through a link', async () => {
    const channel = new FakeChannel({
      'project.list': ({ path }) => ({ root: '/Users/me/app', path, entries: [{ name: 'out', directory: true, size: 0 }, { name: 'report.pdf', directory: false, size: 10 }] }),
      'project.file.link': ({ path }) => link(String(path).split('/').pop()!),
    });
    const pull = puller();
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), pull);
    await store.open('');
    expect(channel.calls[0]).toEqual({ method: 'project.list', params: { workspace_id: 'cmux:w1', surface_id: 'cmux:s1', path: '' } });
    expect(store.getState().listing?.entries.map((e) => e.name)).toEqual(['out', 'report.pdf']);
    await store.open('out');
    expect(store.getState().listing?.path).toBe('out');
    await store.up();
    expect(store.getState().listing?.path).toBe('');
    expect(store.up()).toBeNull();

    const progress: unknown[] = [];
    store.subscribe(() => { const { pulling } = store.getState(); if (pulling) progress.push(pulling.phase); });
    await store.pull(entry('report.pdf'));
    expect(channel.calls.at(-1)).toEqual({ method: 'project.file.link', params: { workspace_id: 'cmux:w1', surface_id: 'cmux:s1', path: 'report.pdf' } });
    expect(pull.pulled).toEqual(['link:https://files.example/o/report.pdf?t=1']);
    expect(progress).toEqual(['link', 'download', 'download']);
    expect(store.getState()).toMatchObject({ pulling: null, message: { text: '已取回 report.pdf', error: false } });
  });

  it('reads small files whole from a computer without links, and stops asking for links', async () => {
    const channel = new FakeChannel({
      'project.read': ({ path }) => ({ name: path, mime_type: 'application/pdf', size: 3, data_base64: 'YWJj' }),
    });
    const pull = puller();
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), pull);
    await store.pull(entry('a.pdf', 3));
    await store.pull(entry('b.pdf', 3));
    expect(channel.calls.map((c) => c.method)).toEqual(['project.file.link', 'project.read', 'project.read']);
    expect(pull.pulled).toEqual(['data:a.pdf', 'data:b.pdf']);
    await store.pull(entry('big.zip', 5 * 1024 * 1024));
    expect(store.getState().message).toEqual({ text: '没能取回 big.zip：电脑上的 Panecast 需要更新，只能取回 4 MB 以内的文件', error: true });
    expect(channel.calls).toHaveLength(3);
  });

  it('reports a refused file and shows small text files in place', async () => {
    const channel = new FakeChannel({
      'project.file.link': () => { throw new RpcCallError('too_large', '文件超过 50 MB'); },
      'project.read': () => ({ name: 'main.py', mime_type: 'application/octet-stream', size: 5, data_base64: 'cHJpbnQ=', text: 'print' }),
    });
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), puller());
    await store.pull(entry('huge.mov', 60 * 1024 * 1024));
    expect(store.getState().message).toEqual({ text: '没能取回 huge.mov：文件超过 50 MB', error: true });
    await store.showText(entry('main.py', 5));
    expect(store.getState().preview?.file.text).toBe('print');
    store.closePreview();
    expect(store.getState().preview).toBeNull();
  });

  it('ignores a listing that arrives after a newer one was asked for', async () => {
    let release: (value: unknown) => void = () => {};
    const channel = new FakeChannel({
      'project.list': ({ path }) => path === 'slow' ? new Promise((resolve) => { release = resolve; }) : { path, entries: [] },
    });
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), puller());
    const slow = store.open('slow');
    await store.open('fast');
    release({ path: 'slow', entries: [] });
    await slow;
    expect(store.getState().listing?.path).toBe('fast');
  });

  it('says why links are missing when updating would not help', async () => {
    const channel = new FakeChannel({ 'project.file.link': () => { throw new RpcCallError('file_links_unavailable', '这台电脑没有配置中转服务器，不能发送文件'); } });
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), puller());
    await store.pull(entry('big.zip', 5 * 1024 * 1024));
    expect(store.getState().message?.text).toBe('没能取回 big.zip：这台电脑没有连接中转服务器，只能取回 4 MB 以内的文件');
    expect(await store.link(entry('a.pdf'))).toBeNull();
    expect(store.getState()).toMatchObject({ linking: null, message: { text: '不能生成下载链接：这台电脑没有连接中转服务器', error: true } });
  });

  it('cancels at once while the computer is still preparing the link', async () => {
    const channel = new FakeChannel({ 'project.file.link': () => new Promise(() => {}) });
    const pulled: string[] = [];
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), puller(), (path) => pulled.push(path));
    const pulling = store.pull(entry('huge.mov', 40 * 1024 * 1024));
    expect(store.getState().pulling?.phase).toBe('link');
    store.cancelPull();
    await pulling;
    expect(store.getState()).toMatchObject({ pulling: null, message: { text: '已取消', error: false } });
    expect(pulled).toEqual([]);
  });

  it('reports pulled files and throttles progress', async () => {
    const channel = new FakeChannel({ 'project.file.link': () => link('a.pdf', 100) });
    const pulled: string[] = [];
    let updates = 0;
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), {
      link: async (_l, { onProgress }) => { for (let i = 1; i <= 100; i++) onProgress(i, 100); return 'ok'; },
      data: async () => '',
    }, (path) => pulled.push(path));
    store.subscribe(() => { if (store.getState().pulling?.phase === 'download') updates++; });
    await store.pull(entry('a.pdf', 100));
    // The phase change, the first chunk and the last one.
    expect(updates).toBe(3);
    expect(pulled).toEqual(['a.pdf']);
  });

  it('retries the folder that failed, not the one on screen', async () => {
    let fail = true;
    const channel = new FakeChannel({ 'project.list': ({ path }) => {
      if (path === 'out' && fail) throw new RpcCallError('not_found', '目录不存在');
      return { path, entries: [] };
    } });
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), puller());
    await store.open('');
    await store.open('out');
    expect(store.getState()).toMatchObject({ error: '读取失败：目录不存在', listing: { path: '' } });
    fail = false;
    await store.retry();
    expect(store.getState()).toMatchObject({ error: null, listing: { path: 'out' } });
  });

  it('cancels a pull', async () => {
    const channel = new FakeChannel({ 'project.file.link': () => link('a.pdf') });
    const store = new RemoteFilesStore(new ProjectFileSource(channel, target), {
      link: (_l, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
      data: async () => '',
    });
    const pulling = store.pull(entry('a.pdf'));
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    store.cancelPull();
    await pulling;
    expect(store.getState()).toMatchObject({ pulling: null, message: { text: '已取消', error: false } });
  });
});

describe('a shared window’s folder', () => {
  it('browses only through the shared folder methods', async () => {
    const channel = new FakeChannel({
      'share.dir.list': ({ path }) => ({ path, entries: [{ name: 'out', directory: true }, { name: '论文.docx', directory: false, size: 9, mtime_ms: 5 }] }),
      'share.file.link': ({ path }) => link(String(path)),
    });
    const pull = puller();
    const store = new RemoteFilesStore(new ShareFileSource(channel), pull);
    await store.open('');
    await store.pull(store.getState().listing!.entries[1]);
    expect(channel.calls).toEqual([
      { method: 'share.dir.list', params: { path: '' } },
      { method: 'share.file.link', params: { path: '论文.docx' } },
    ]);
    expect(pull.pulled).toHaveLength(1);
  });

  it('falls back to the newest files on an older gateway, but not for a refused folder', async () => {
    const channel = new FakeChannel({
      'share.dir.list': () => { throw new RpcCallError('forbidden', '分享窗口只能操作被分享的这一个终端'); },
      'share.files.list': () => ({ files: [{ path: 'a/b.pdf', name: 'b.pdf', size: 1, mtime_ms: 1 }] }),
    });
    const store = new RemoteFilesStore(new ShareFileSource(channel), puller());
    await store.open('');
    expect(store.getState().listing).toMatchObject({ flat: true, entries: [{ path: 'a/b.pdf' }] });
    await store.open('..');
    expect(store.getState().error).toBe('读取失败：分享窗口只能操作被分享的这一个终端');
    expect(channel.calls.map((c) => c.method)).toEqual(['share.dir.list', 'share.files.list', 'share.dir.list']);
  });

  it('never reads files whole for a guest', async () => {
    const channel = new FakeChannel({ 'share.file.link': () => { throw new RpcCallError('file_links_unavailable', '这台电脑没有配置中转服务器，不能发送文件'); } });
    const store = new RemoteFilesStore(new ShareFileSource(channel), puller());
    await store.pull(entry('a.pdf'));
    await store.showText(entry('a.txt'));
    expect(channel.calls.map((c) => c.method)).toEqual(['share.file.link']);
    expect(store.getState().message?.text).toBe('没能取回 a.pdf：这台电脑没有配置中转服务器，不能发送文件');
  });
});

import { RpcCallError, type ConnectionStatus } from '../../protocol/connection';
import type { PushFrame } from '../../protocol/frames';
import { agentItem } from '../agentData';
import { cleanTimeline } from '../cleanTimeline';
import { loadRemoteImage, loadSurfaceSnapshot } from '../imageLoader';
import { previewsAsImage, ProjectFileSource, RemoteFilesStore, ShareFileSource, type Puller, type RemoteEntry } from '../remoteFiles';
import { isTerminalSurface, listSurfaces, surfaceKindBadge } from '../surfaces';
import { TerminalSession, type RpcChannel } from '../terminalSession';
import { WorkspaceStore } from '../workspaceStore';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class FakeChannel implements RpcChannel {
  isOpen = true;
  calls: { method: string; params: Record<string, unknown> }[] = [];
  constructor(private readonly handlers: Record<string, (params: Record<string, unknown>) => unknown>) {}
  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    const fn = this.handlers[method];
    if (!fn) throw new RpcCallError('method_not_found', `unsupported ${method}`);
    return (await fn(params)) as T;
  }
  onPush(_listener: (frame: PushFrame) => void) { return () => {}; }
  onStatus(listener: (status: ConnectionStatus) => void) { listener({ state: 'open' }); return () => {}; }
}

const noopPuller: Puller = {
  link: async () => 'ok',
  data: async () => 'ok',
};

const entry = (path: string, size = 128): RemoteEntry => ({
  name: path.split('/').pop()!,
  path,
  size,
  directory: false,
  mtimeMs: null,
});

describe('cmux image surfaces and image loading', () => {
  it('lists cmux filePreview and markdown surfaces while keeping browser out and skipping terminal polling on previews', async () => {
    const channel = new FakeChannel({
      'window.list': () => ({ windows: [{ id: 'win-1', key: true }] }),
      'workspace.list': () => ({ window_id: 'win-1', workspaces: [{ id: 'ws-1', title: 'Design', selected: true }] }),
      'surface.list': () => ({
        surfaces: [
          { id: 's-term', title: 'claude', index: 0, focused: false, type: 'terminal' },
          { id: 's-img', title: 'mockup.png', index: 1, focused: true, type: 'file_preview', file_path: '/Users/me/mockup.png' },
          { id: 's-doc', title: 'README.md', index: 2, focused: false, type: 'markdown', file_path: '/Users/me/README.md' },
          { id: 's-web', title: 'Google', index: 3, focused: false, type: 'browser' },
        ],
      }),
    });

    const surfaces = await listSurfaces(channel, 'ws-1', 'win-1');
    expect(surfaces.map((s) => ({ id: s.id, type: s.type, badge: surfaceKindBadge(s), filePath: s.filePath }))).toEqual([
      { id: 's-term', type: 'terminal', badge: null, filePath: undefined },
      { id: 's-img', type: 'filepreview', badge: '图片', filePath: '/Users/me/mockup.png' },
      { id: 's-doc', type: 'markdown', badge: '文档', filePath: '/Users/me/README.md' },
    ]);

    const store = new WorkspaceStore(channel);
    await store.refresh();
    expect([...new Set(store.activityTargets().map((t) => t.surfaceId))]).toEqual(['s-term']);

    const session = new TerminalSession(channel, {
      canSubscribe: (t) => {
        const found = store.getState().surfaces[t.workspaceId]?.find((s) => s.id === t.surfaceId);
        return !found || isTerminalSurface(found);
      },
    });
    session.setTarget({ workspaceId: 'ws-1', surfaceId: 's-img' });
    expect(channel.calls.filter((c) => c.method === 'surface.subscribe')).toHaveLength(0);
    session.dispose();
    store.dispose();
  });

  it('preserves conversation images through agentItem and cleanTimeline', () => {
    const parsed = agentItem({
      id: 'u1',
      type: 'userMessage',
      content: [{ type: 'text', text: '[图片]' }],
      images: [{ path: '/tmp/pasted.png', mime_type: 'image/png' }],
    });
    expect(parsed?.images).toEqual([{ path: '/tmp/pasted.png', mimeType: 'image/png' }]);
    const rows = cleanTimeline([parsed!]);
    expect(rows).toEqual([{ kind: 'user', key: 'u1', text: '[图片]', images: [{ path: '/tmp/pasted.png', mimeType: 'image/png' }] }]);
  });

  it('caches remote images, falls back to download links when over 4 MB, and loads cmux snapshots', async () => {
    const channel = new FakeChannel({
      'project.read': ({ path }) => {
        if (path === 'huge.png') throw new RpcCallError('too_large', '文件超过 4 MB');
        return { name: String(path), mime_type: 'image/png', size: 68, data_base64: PNG_BASE64 };
      },
      'project.file.link': ({ path }) => ({
        url: `https://files.example/${path}`,
        name: String(path),
        size: 6 * 1024 * 1024,
        type: 'image/png',
      }),
      'surface.snapshot': () => ({
        name: 'cmux-screen.jpg',
        mime_type: 'image/jpeg',
        size: 68,
        width: 1200,
        height: 800,
        data_base64: PNG_BASE64,
      }),
    });

    const target = { workspaceId: 'ws-1', surfaceId: 's-1' };
    const first = await loadRemoteImage(channel, target, './chart.png');
    const second = await loadRemoteImage(channel, target, 'chart.png');
    expect(first.uri).toBe(`data:image/png;base64,${PNG_BASE64}`);
    expect(second).toBe(first);
    expect(channel.calls.filter((c) => c.method === 'project.read')).toHaveLength(1);

    const large = await loadRemoteImage(channel, target, 'huge.png');
    expect(large.uri).toBe('https://files.example/huge.png');

    const snap = await loadSurfaceSnapshot(channel, target, 'win-1');
    expect(snap).toMatchObject({ name: 'cmux-screen.jpg', width: 1200, height: 800, mimeType: 'image/jpeg' });
  });

  it('previews images inline in RemoteFilesStore for both owners and guests', async () => {
    expect(previewsAsImage(entry('out/图表.png'))).toBe(true);
    expect(previewsAsImage(entry('report.pdf'))).toBe(false);

    const ownerChannel = new FakeChannel({
      'project.read': () => ({ name: '图表.png', mime_type: 'image/png', size: 68, data_base64: PNG_BASE64 }),
    });
    const ownerStore = new RemoteFilesStore(new ProjectFileSource(ownerChannel, { workspaceId: 'w', surfaceId: 's' }), noopPuller);
    await ownerStore.showImage(entry('out/图表.png', 68));
    expect(ownerStore.getState().preview?.imageUri).toBe(`data:image/png;base64,${PNG_BASE64}`);

    const guestChannel = new FakeChannel({
      'share.file.link': () => ({ url: 'https://files.example/guest.png', name: 'guest.png', size: 100, type: 'image/png' }),
    });
    const guestStore = new RemoteFilesStore(new ShareFileSource(guestChannel), noopPuller);
    await guestStore.showImage(entry('guest.png', 100));
    expect(guestStore.getState().preview?.imageUri).toBe('https://files.example/guest.png');
    expect(guestChannel.calls.map((c) => c.method)).toEqual(['share.file.link']);
  });
});

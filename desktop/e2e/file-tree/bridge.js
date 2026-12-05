// Isolated gateway fixture for the file tree. No real sockets, credentials, files or input.
// window.__fixtureGuest: the computer is a shared window (a guest's key), so only share.* answers.
(() => {
  localStorage.clear();
  const listeners = new Set(), calls = [], native = [];
  const guest = window.__fixtureGuest === true;
  localStorage.setItem('panecast.session-memory.v1', JSON.stringify({ version: 1, computers: { fixture: { recent: [], windowId: 'window', lastTarget: { workspaceId: 'w-a', surfaceId: 'a' } } } }));
  const computer = { id: 'fixture', name: '测试电脑', pairedAt: new Date().toISOString(), broker: { serverUrl: 'https://qa.invalid', relayId: 'fixture', deviceId: 'fixture', token: 'fixture-only' },
    ...(guest ? { share: { name: '叶子分享' } } : {}) };
  const secrets = new Map([['panecast.computers.v2', JSON.stringify({ version: 2, selectedId: 'fixture', computers: [computer], transport: { fixture: 'broker' } })]]);
  // The terminal's folder (owner) or the shared folder (guest).
  const tree = guest
    ? { '': [{ name: '图表', directory: true }, { name: '论文.docx', size: 2048, mtime_ms: 1 }], '图表': [{ name: 'plot.png', size: 900, mtime_ms: 1 }] }
    : { '': [{ name: 'src', directory: true }, { name: 'README.md', size: 120 }, { name: 'docs', directory: true }],
        src: [{ name: 'lib', directory: true }, { name: 'main.ts', size: 2000 }], 'src/lib': [{ name: 'util.ts', size: 10 }], docs: [] };
  let socket, revision = 0;
  const emit = event => { for (const listener of listeners) listener(event); };
  const frame = data => emit({ id: socket, type: 'message', data: JSON.stringify(data) });
  const fail = (code, message) => Object.assign(new Error(message), { code });
  async function rpc(method, params) {
    calls.push({ method, params });
    if (method === 'relay.info') return guest ? { backend: 'hub', protocol_version: 1, sources: [], share: { id: 's', name: '叶子分享', workspace_id: 'w-a', surface_id: 'a', files: { list: true, tree: true, links: true, upload: true } } } : { backend: 'hub' };
    if (method === 'window.list') return { windows: [{ id: 'window', ref: 'window:1', workspace_count: 1, key: true }] };
    if (method === 'workspace.list') return { window_id: 'window', workspaces: [{ id: 'w-a', title: '项目 A', index: 0, ...(guest ? { access: 'shared' } : {}) }] };
    if (method === 'surface.list') return { surfaces: [{ id: 'a', title: '终端 A', type: 'terminal', focused: true }] };
    if (method === 'surface.subscribe') { setTimeout(() => frame({ type: 'screen.full', surface_id: 'a', rev: ++revision, rows: ['$ ls', 'README.md  src  docs', '$ '], cols: 90, rowsCount: 3, cursor: { x: 2, y: 2 } }), 30); return {}; }
    if (method === 'terminal.conversation.batch') return { results: params.requests.map(() => ({ ok: true, result: { available: false } })) };
    if (method === 'inbox.sync') return { events: [], cursor: '0', head: '0', more: false };
    if (method.startsWith('project.')) {
      if (guest) throw fail('forbidden', '分享窗口不能使用这个操作');
      if (method === 'project.list') { const entries = tree[params.path]; if (!entries) throw fail('not_found', '找不到'); return { root: '/fixture/app', path: params.path, entries, truncated: false }; }
      if (method === 'project.file.link') return { url: `https://files.invalid/${encodeURIComponent(params.path)}`, name: params.path.split('/').pop(), path: params.path, size: 1, type: 'x', expires_at: '' };
    }
    if (method.startsWith('share.')) {
      if (!guest) throw fail('method_not_found', '统一网关不支持这个操作');
      if (method === 'share.dir.list') { const entries = tree[params.path]; if (!entries) throw fail('forbidden', '只能打开分享目录里的文件'); return { path: params.path, entries, truncated: false }; }
      if (method === 'share.files.list') return { files: [{ path: '论文.docx', name: '论文.docx', size: 2048, mtime_ms: 1 }] };
      if (method === 'share.file.link') return { url: `https://files.invalid/${encodeURIComponent(params.path)}`, name: params.path.split('/').pop(), path: params.path, size: 1, type: 'x', expires_at: '' };
    }
    return {};
  }
  window.panecastDesktop = {
    version: 1,
    getSecret: async key => secrets.get(key) ?? null, setSecret: async (key, value) => { secrets.set(key, value); }, deleteSecret: async key => { secrets.delete(key); },
    request: async () => ({ status: 200, body: '{}' }), abortRequest() {},
    connectSocket: async id => { socket = id; setTimeout(() => emit({ id, type: 'open' }), 0); },
    sendSocket: (id, data) => {
      const value = JSON.parse(data);
      if (value.method) void rpc(value.method, value.params ?? {}).then(result => frame({ id: value.id, ok: true, result }),
        error => frame({ id: value.id, ok: false, error: { code: error.code ?? 'internal_error', message: error.message } }));
      else if (value.type === 'ping') frame({ type: 'pong' });
    },
    closeSocket() {}, onSocket: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    notify: async () => true, onNotification: () => () => {},
    dialog: async options => options.cancelId, writeClipboard: async () => true,
    // The Mac app's native file calls, recorded.
    openSharedFile: async (url, name) => { native.push({ call: 'openSharedFile', url, name }); return { path: `/Users/qa/Downloads/Panecast/${name}`, opened: true }; },
    fetchDragFile: async (url, name) => { native.push({ call: 'fetchDragFile', url, name }); await new Promise(resolve => setTimeout(resolve, 150)); return `/Users/qa/Library/Caches/drag-files/1/${name}`; },
    startFileDrag: async path => { native.push({ call: 'startFileDrag', path }); return true; },
    showLocalFile: async (path, reveal) => { native.push({ call: 'showLocalFile', path, reveal }); return !reveal; },
  };
  window.panecastFixture = { calls, native };
})();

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
  // A Claude conversation as the gateway reads it, with what Claude Code itself adds.
  const conversation = { available: true, provider: 'claude', conversation_id: 'c1', generation: 'g', revision: 'r1', active: true, next_cursor: null, items: [
    { id: 'u1', type: 'userMessage', sequence: 1, content: [{ type: 'text', text: '帮我把登录页的报错修一下' }] },
    { id: 'a1', type: 'agentMessage', sequence: 2, phase: 'commentary', text: '先看一下**登录**相关的代码。' },
    { id: 't1', type: 'commandExecution', sequence: 3, tool: 'Bash', command: 'git status', aggregatedOutput: 'On branch main\nnothing to commit', status: 'completed' },
    { id: 't2', type: 'toolExecution', sequence: 4, tool: 'Read', command: 'src/login.ts', status: 'completed' },
    { id: 't3', type: 'fileChange', sequence: 5, changes: [{ path: 'src/login.ts', diff: '-a\n+b' }], status: 'completed' },
    { id: 'n1', type: 'userMessage', sequence: 6, content: [{ type: 'text', text: '<task-notification>\n<task-id>b9</task-id>\n<status>completed</status>\n</task-notification>' }] },
    { id: 'u2', type: 'userMessage', sequence: 7, content: [{ type: 'text', text: '<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>42</command-args>' }] },
    { id: 'a2', type: 'agentMessage', sequence: 8, phase: 'final', text: '## 已修好\n- 报错来自 `token` 过期\n- 测试全部通过' },
    { id: 't4', type: 'commandExecution', sequence: 9, tool: 'Bash', command: 'npm test -- --watch', status: 'inProgress' },
  ] };
  let socket, revision = 0;
  const emit = event => { for (const listener of listeners) listener(event); };
  const frame = data => emit({ id: socket, type: 'message', data: JSON.stringify(data) });
  // Tests may show another screen (window.__fixtureScreen(rows)) and change the record (window.__fixtureConversation).
  const showScreen = rows => frame({ type: 'screen.full', surface_id: 'a', rev: ++revision, rows, cols: 90, rowsCount: rows.length, cursor: { x: 2, y: rows.length - 1 } });
  window.__fixtureScreen = showScreen;
  window.__fixtureConversation = conversation;
  const fail = (code, message) => Object.assign(new Error(message), { code });
  async function rpc(method, params) {
    calls.push({ method, params });
    // Other fixtures (folder-sync) answer their own methods first.
    const extra = window.__fixtureRpc?.(method, params);
    if (extra !== undefined) return extra;
    if (method === 'relay.info') return guest ? { backend: 'hub', protocol_version: 1, sources: [], share: { id: 's', name: '叶子分享', workspace_id: 'w-a', surface_id: 'a', files: { list: true, tree: true, links: true, upload: true } } } : { backend: 'hub' };
    if (method === 'window.list') return { windows: [{ id: 'window', ref: 'window:1', workspace_count: 1, key: true }] };
    if (method === 'workspace.list') return { window_id: 'window', workspaces: [{ id: 'w-a', title: '项目 A', index: 0, ...(guest ? { access: 'shared' } : {}) }] };
    if (method === 'surface.list') return { surfaces: [{ id: 'a', title: '终端 A', type: 'terminal', focused: true }] };
    if (method === 'surface.subscribe') { setTimeout(() => showScreen(['$ ls', 'README.md  src  docs', '已写入 /fixture/app/docs/确认书-v3.html （共 3 页）', '大文件：~/项目/心灯-确认书-v3.html', '$ ']), 30); return {}; }
    if (method === 'terminal.conversation.batch') return { results: params.requests.map(() => ({ ok: true, result: { ...conversation, items: conversation.items.slice(-3), summary: true } })) };
    if (method === 'terminal.conversation') return conversation;
    if (method === 'inbox.sync') return { events: [], cursor: '0', head: '0', more: false };
    if (method.startsWith('project.')) {
      if (guest) throw fail('forbidden', '分享窗口不能使用这个操作');
      if (method === 'project.list') { const entries = tree[params.path]; if (!entries) throw fail('not_found', '找不到'); return { root: '/fixture/app', path: params.path, entries, truncated: false }; }
      if (method === 'project.read') {
        const text = { 'README.md': '# Fixture readme\n正文第一行', 'src/main.ts': 'export const main = 1;\n', '/fixture/app/docs/确认书-v3.html': '<h1>确认书 v3</h1><p style="color:#c00">分红权追加</p><script>parent.postMessage("ran","*")</script>' }[params.path];
        if (params.path === '~/项目/心灯-确认书-v3.html') throw fail('too_large', '文件超过 4 MB，请下载后查看');
        if (text === undefined) throw fail('not_found', '找不到');
        const data = btoa(String.fromCharCode(...new TextEncoder().encode(text)));
        return { name: params.path.split('/').pop(), mime_type: 'text/plain', size: text.length, data_base64: data, text };
      }
      if (method === 'project.file.link') return { url: `https://files.invalid/${encodeURIComponent(params.path)}`, name: params.path.split('/').pop(), path: params.path, size: 1, type: 'x', expires_at: '' };
    }
    if (method.startsWith('share.')) {
      if (!guest) throw fail('method_not_found', '统一网关不支持这个操作');
      if (method === 'share.dir.list') { const entries = tree[params.path]; if (!entries) throw fail('forbidden', '只能打开分享目录里的文件'); return { path: params.path, entries, truncated: false }; }
      if (method === 'share.files.list') return { files: [{ path: '论文.docx', name: '论文.docx', size: 2048, mtime_ms: 1 }] };
      if (method === 'share.file.read') {
        if (params.path !== '图表/plot.png') throw fail('forbidden', '只能打开分享目录里的文件');
        // A 1×1 PNG.
        return { name: 'plot.png', mime_type: 'image/png', size: 68, data_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
      }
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
    downloadFile: async (url, name) => { native.push({ call: 'downloadFile', url, name }); return `/Users/qa/Downloads/Panecast/${name}`; },
    quickLook: async path => { native.push({ call: 'quickLook', path }); },
    readTextFile: async path => { native.push({ call: 'readTextFile', path }); return '<h1>心灯确认书（大文件）</h1>'; },
  };
  window.panecastFixture = { calls, native };
})();

// Two paired computers for the desktop sidebar that lists them all. No real sockets,
// credentials, model calls or input: each socket answers as the computer its URL names.
(() => {
  const computer = (id, name) => ({ id, name, pairedAt: new Date().toISOString(), broker: { serverUrl: 'https://qa.invalid', relayId: id, deviceId: `device-${id}`, token: 'fixture-only' } });
  // Kept across a reload (sessionStorage), so a folded section can be checked after relaunch.
  if (!sessionStorage.getItem('all-computers-fixture')) {
    localStorage.clear();
    localStorage.setItem('panecast.session-memory.v1', JSON.stringify({ version: 1, computers: { studio: { recent: [], windowId: 'window', lastTarget: { workspaceId: 'w-studio-1', surfaceId: 'studio-1' } } } }));
    sessionStorage.setItem('all-computers-fixture', '1');
  }
  const secrets = new Map([['panecast.computers.v2', JSON.stringify({ version: 2, selectedId: 'studio', computers: [computer('studio', '工作室 Mac'), computer('laptop', '笔记本')], transport: { studio: 'broker', laptop: 'broker' } })]]);
  const machines = {
    studio: { workspaces: { 'w-studio-1': ['studio-1'], 'w-studio-2': ['studio-2'] }, title: '工作室' },
    laptop: { workspaces: { 'w-laptop-1': ['laptop-1', 'laptop-2'] }, title: '笔记本' },
  };
  const listeners = new Set(), calls = [], sockets = new Map(), opened = [];
  const emit = (event) => { for (const listener of listeners) listener(event); };
  const frame = (id, data) => emit({ id, type: 'message', data: JSON.stringify(data) });
  function conversation({ surface_id: id }) {
    if (id !== 'laptop-1') return { available: false };
    return { available: true, provider: 'codex', conversation_id: 'chat-laptop-1', generation: 'fixture', revision: '1:true', active: true,
      items: [{ id: 'user-1', type: 'userMessage', sequence: 10, content: [{ type: 'text', text: '请运行测试' }] }], head_sequence: 11 };
  }
  async function rpc(machine, socket, method, params) {
    calls.push({ machine, method, params });
    const m = machines[machine];
    if (method === 'relay.info') return { backend: 'hub' };
    if (method === 'window.list') return { windows: [{ id: 'window', ref: 'window:1', workspace_count: Object.keys(m.workspaces).length, key: true }] };
    if (method === 'workspace.list') return { window_id: 'window', workspaces: Object.keys(m.workspaces).map((id, index) => ({ id, title: m.titles?.[id] ?? `${m.title}项目 ${index + 1}`, index })) };
    if (method === 'workspace.rename') { m.titles = { ...m.titles, [params.workspace_id]: params.title }; return {}; }
    if (method === 'surface.list') return { surfaces: (m.workspaces[params.workspace_id] ?? []).map((s, index) => ({ id: s, title: `终端 ${s}`, index, type: 'terminal', focused: index === 0 })) };
    if (method === 'surface.subscribe') { setTimeout(() => frame(socket, { type: 'screen.full', surface_id: params.surface_id, rev: 1, rows: [`${m.title}$ 这是 ${params.surface_id}`], cols: 80, rowsCount: 1, cursor: { x: 2, y: 0 } }), 20); return {}; }
    // laptop-1 runs an agent turn; the others have no conversation.
    if (method === 'terminal.conversation.batch') return { results: params.requests.map((request) => ({ ok: true, result: conversation(request) })) };
    if (method === 'terminal.conversation') return conversation(params);
    if (method === 'inbox.sync') return { events: [], cursor: '0', head: '0', more: false };
    if (method === 'source.list') return { sources: [] };
    return {};
  }
  window.panecastDesktop = {
    version: 1,
    getSecret: async (key) => secrets.get(key) ?? null, setSecret: async (key, value) => { secrets.set(key, value); }, deleteSecret: async (key) => { secrets.delete(key); },
    request: async () => ({ status: 200, body: '{}' }), abortRequest() {},
    connectSocket: async (id, url) => {
      const machine = new URL(url).searchParams.get('relay_id');
      sockets.set(id, machine); opened.push(machine);
      setTimeout(() => emit({ id, type: 'open' }), 0);
    },
    sendSocket: (id, data) => {
      const value = JSON.parse(data);
      if (value.method) void rpc(sockets.get(id), id, value.method, value.params ?? {}).then((result) => frame(id, { id: value.id, ok: true, result }));
      else if (value.type === 'ping') frame(id, { type: 'pong' });
    },
    closeSocket(id) { calls.push({ machine: sockets.get(id), method: 'close' }); sockets.delete(id); },
    onSocket: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    notify: async () => true, onNotification: () => () => {},
    dialog: async (options) => options.cancelId, writeClipboard: async () => true,
    setTray: async () => {}, onTray: () => () => {},
  };
  window.panecastFixture = { calls, opened };
})();

// Isolated gateway fixture for the sidebar's workspace order. No real sockets, credentials, model calls or input.
// Kept across a reload (sessionStorage) so the saved order can be checked after relaunch.
(() => {
  const computer = { id: 'fixture', name: '测试电脑', pairedAt: new Date().toISOString(), broker: { serverUrl: 'https://qa.invalid', relayId: 'fixture', deviceId: 'fixture', token: 'fixture-only' } };
  if (!sessionStorage.getItem('sidebar-order-fixture')) {
    localStorage.clear();
    localStorage.setItem('panecast.session-memory.v1', JSON.stringify({ version: 1, computers: { fixture: { recent: [], windowId: 'window', lastTarget: { workspaceId: 'w-a', surfaceId: 'a' } } } }));
    sessionStorage.setItem('sidebar-order-fixture', '1');
  }
  const listeners = new Set(), calls = [], trays = [];
  let trayListener = null;
  const secrets = new Map([['panecast.computers.v2', JSON.stringify({ version: 2, selectedId: 'fixture', computers: [computer], transport: { fixture: 'broker' } })]]);
  // cmux's own order, which it changes when a notification arrives. Workspace C has two terminals.
  let cmuxOrder = ['a', 'b', 'c', 'd'];
  const terminals = { a: ['a'], b: ['b'], c: ['c', 'c2'], d: ['d'] };
  const runs = new Map(['a', 'b', 'c', 'c2', 'd'].map((id) => [id, { active: false, turn: 1 }]));
  let socket;
  const emit = (event) => { for (const listener of listeners) listener(event); };
  const frame = (data) => emit({ id: socket, type: 'message', data: JSON.stringify(data) });
  function conversation({ surface_id: id }) {
    const run = runs.get(id);
    const items = [{ id: `user-${run.turn}`, type: 'userMessage', sequence: run.turn * 10, content: [{ type: 'text', text: '请运行测试' }] }];
    if (!run.active) items.push({ id: `reply-${run.turn}`, type: 'agentMessage', sequence: run.turn * 10 + 1, phase: 'final', text: `终端 ${id} 第 ${run.turn} 轮完成` });
    return { available: true, provider: 'codex', conversation_id: `chat-${id}`, generation: 'fixture', revision: `${run.turn}:${run.active}`, active: run.active, items, head_sequence: run.turn * 10 + 2 };
  }
  async function rpc(method, params) {
    calls.push({ method, params });
    if (method === 'relay.info') return { backend: 'hub' };
    if (method === 'window.list') return { windows: [{ id: 'window', ref: 'window:1', workspace_count: 4, key: true }] };
    if (method === 'workspace.list') return { window_id: 'window', workspaces: cmuxOrder.map((id, index) => ({ id: `w-${id}`, title: `项目 ${id.toUpperCase()}`, index })) };
    if (method === 'surface.list') { const id = params.workspace_id.slice(2); return { surfaces: terminals[id].map((s, index) => ({ id: s, title: `终端 ${s.toUpperCase()}`, index, type: 'terminal', focused: index === 0 })) }; }
    if (method === 'surface.subscribe') { setTimeout(() => frame({ type: 'screen.full', surface_id: params.surface_id, rev: 1, rows: ['$ '], cols: 80, rowsCount: 1, cursor: { x: 2, y: 0 } }), 20); return {}; }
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
    connectSocket: async (id) => { socket = id; setTimeout(() => emit({ id, type: 'open' }), 0); },
    sendSocket: (id, data) => {
      const value = JSON.parse(data);
      if (value.method) void rpc(value.method, value.params ?? {}).then((result) => frame({ id: value.id, ok: true, result }));
      else if (value.type === 'ping') frame({ type: 'pong' });
    },
    closeSocket() {}, onSocket: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    notify: async () => true, onNotification: () => () => {},
    dialog: async (options) => options.cancelId, writeClipboard: async () => true,
    // The menu bar's status item, recorded; a chosen item comes back by id.
    setTray: async (model) => { trays.push(model); },
    onTray: (listener) => { trayListener = listener; return () => { trayListener = null; }; },
  };
  window.panecastFixture = {
    calls, trays,
    chooseTray(id) { trayListener?.(id); },
    /** Claude Code asks for permission in a terminal (a hook the computer pushes). */
    ask(workspaceId, surfaceId) { frame({ type: 'event', category: 'hook', name: 'claude.permission_prompt', payload: { workspace_id: workspaceId, surface_id: surfaceId, source: 'Claude Code', message: '要运行 rm -rf build 吗？' } }); },
    run(id) { const current = runs.get(id); runs.set(id, { active: true, turn: current.turn + 1 }); },
    complete(id) { runs.get(id).active = false; },
    /** cmux moves workspaces itself (a notification arrived) and says so. */
    cmuxReorder(order) { cmuxOrder = order; frame({ type: 'event', category: 'workspace', name: 'workspace.moved', payload: {} }); },
  };
})();

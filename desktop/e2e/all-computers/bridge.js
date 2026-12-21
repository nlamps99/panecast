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
  const chats = location.search.includes('chats');
  const machines = {
    studio: { workspaces: { 'w-studio-1': ['studio-1'], 'w-studio-2': ['studio-2'] }, title: '工作室' },
    laptop: { workspaces: { 'w-laptop-1': ['laptop-1', 'laptop-2'] }, title: '笔记本' },
  };
  if (chats) {
    machines.studio.workspaces['w-studio-1'] = ['studio-1', 'review', 'shell'];
    machines.studio.titles = { 'w-studio-1': 'Panecast', 'w-studio-2': 'Desktop' };
  }
  const listeners = new Set(), calls = [], sockets = new Map(), opened = [];
  const emit = (event) => { for (const listener of listeners) listener(event); };
  const frame = (id, data) => emit({ id, type: 'message', data: JSON.stringify(data) });
  function conversation({ surface_id: id, cursor }) {
    if (chats && id === 'review') {
      const offset = cursor ? 0 : 80;
      const items = Array.from({ length: 80 }, (_, i) => ({
        id: 'reply-' + (offset + i), sequence: offset + i, type: 'agentMessage',
        text: '审查记录 ' + (offset + i) + '。' + (i === 79 ? '两个窗口都能正常打开。' : '正在逐项核对文件和工作区。'),
      }));
      return { available: true, name: '代码审查', provider: 'codex', conversation_id: id, generation: id, revision: 'v1', active: false,
        items, next_cursor: cursor ? null : 'older', head_sequence: 160 };
    }
    if (chats && id === 'studio-1') {
      return { available: true, provider: 'codex', name: 'Chief', conversation_id: id, generation: id, revision: '1', active: false,
        items: [
          { id: 'm1', sequence: 1, type: 'userMessage', content: [{ type: 'text', text: '检查一下工作区切换，整理好结果发给我。' }] },
          { id: 'm2', sequence: 2, type: 'agentMessage', text: '我会分别验证经典版和 cmux 2.0，然后检查切换前后的连接状态。' },
          { id: 'm3', sequence: 3, type: 'commandExecution', command: 'npm test', status: 'completed', output: 'ok' },
          { id: 'm4', sequence: 4, type: 'agentMessage', text: '### 窗口切换已验证\n\n- **工作室 Mac** 和笔记本都能独立切换窗口。\n- 连接正常，切换没有打断终端会话。\n\n可以用下面的命令再验证一次。\n\n```sh\nnode e2e/all-computers/verify.mjs\n```' },
        ], head_sequence: 5 };
    }
    if (id !== 'laptop-1') return { available: false };
    return { available: true, provider: 'codex', conversation_id: 'chat-laptop-1', generation: 'fixture', revision: '1:true', active: true,
      items: [{ id: 'user-1', type: 'userMessage', sequence: 10, content: [{ type: 'text', text: '请运行测试' }] }], head_sequence: 11 };
  }
  async function rpc(machine, socket, method, params) {
    calls.push({ machine, method, params });
    const m = machines[machine];
    if (method === 'relay.info') return { backend: 'hub' };
    if (method === 'window.list') return { windows: [
      { id: 'window', ref: 'cmux', workspace_count: Object.keys(m.workspaces).length, key: true },
      { id: 'rc', ref: 'cmux RC', workspace_count: 1 },
      { id: 'nightly', ref: 'cmux NIGHTLY', workspace_count: 1 },
    ] };
    if (method === 'workspace.list' && ['rc', 'nightly'].includes(params.window_id)) {
      return { window_id: params.window_id, workspaces: [{ id: 'alternate', title: m.title + ' ' + params.window_id, index: 0 }] };
    }
    if (method === 'workspace.list') return { window_id: 'window', workspaces: Object.keys(m.workspaces).map((id, index) => ({ id, title: m.titles?.[id] ?? `${m.title}项目 ${index + 1}`, index })) };
    if (method === 'workspace.rename') { m.titles = { ...m.titles, [params.workspace_id]: params.title }; return {}; }
    if (method === 'surface.list') return { surfaces: (m.workspaces[params.workspace_id] ?? []).map((s, index) => ({ id: s, title: chats ? ({ 'studio-1': 'Chief', review: '代码审查', shell: 'zsh' }[s] ?? s) : `终端 ${s}`, ...(chats && ['studio-1', 'review'].includes(s) ? { cmux_chat: { kind: s === 'studio-1' ? 'chief' : 'agent' } } : {}), index, type: 'terminal', focused: index === 0 })) };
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

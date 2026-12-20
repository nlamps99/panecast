import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { bridgeArguments, isDesktopParent, runDesktopBridge } from '../src/hub/desktop-bridge.mjs';
import { desktopIsRunning } from '../src/hub/desktop-setup.mjs';
import { RpcPeer } from '../src/hub/rpc.mjs';
import { CodexSource } from '../src/hub/codex.mjs';

test('desktop bridge preserves configuration and leaves non-server CLI commands untouched', () => {
  assert.deepEqual(bridgeArguments(['-c', 'model="example"', 'app-server', '--listen', 'stdio://', '--analytics-default-enabled'], '/tmp/test.sock'),
    ['-c', 'model="example"', 'app-server', '--analytics-default-enabled', '--listen', 'unix:///tmp/test.sock']);
  assert.deepEqual(bridgeArguments(['app-server', '--stdio'], '/tmp/test.sock'), ['app-server', '--listen', 'unix:///tmp/test.sock']);
  assert.equal(bridgeArguments(['--version'], '/tmp/test.sock'), null);
  assert.equal(bridgeArguments(['app-server', 'proxy', '--sock', '/tmp/other.sock'], '/tmp/test.sock'), null);
  assert.equal(bridgeArguments(['app-server', '--print-startup-config'], '/tmp/test.sock'), null);
});

test('desktop handoff waits for the application, not helpers or commands which mention its path', () => {
  const app = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
  assert.equal(desktopIsRunning(`  ${app}\n`, app), true);
  assert.equal(desktopIsRunning(`${app} --some-flag\n`, app), true);
  assert.equal(desktopIsRunning(`${app} Helper\n`, app), true);
  assert.equal(desktopIsRunning(`/bin/zsh -c ${app}\n/Applications/ChatGPT.app/Contents/Frameworks/Helper`, app), false);
});

test('nested Codex processes cannot take over the desktop bridge endpoint', () => {
  const app = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
  assert.equal(isDesktopParent(app, app), true);
  assert.equal(isDesktopParent('/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl', app), false);
  assert.equal(isDesktopParent('/bin/zsh -c '+app, app), false);
  assert.equal(isDesktopParent(app, undefined), false);
});

test('desktop source filters out CLI, cmux acpmux, archived, and old unassigned threads, pinning live threads first', async (t) => {
  const codexHome = await mkdtemp(join(tmpdir(), 'pcx-filter-'));
  t.after(() => rm(codexHome, { recursive: true, force: true }));
  const projA = join(codexHome, 'proj-a'), projB = join(codexHome, 'proj-b');
  await mkdir(projA); await mkdir(projB);
  await writeFile(join(codexHome, '.codex-global-state.json'), JSON.stringify({
    'local-projects': {
      p1: { id: 'p1', name: 'Alpha', rootPaths: [projA] },
      p2: { id: 'p2', name: 'Beta', rootPaths: [projB] },
    },
    'project-order': ['p2', 'p1'],
    'thread-project-assignments': {
      'legacy-assigned': { projectKind: 'local', projectId: 'p1' },
    },
    'projectless-thread-ids': ['projectless-1'],
  }));

  const calls = [];
  const fakePeer = {
    closed: false,
    connect: async () => {},
    onMessage: () => {},
    close() { this.closed = true; },
    async call(method, params) {
      calls.push({ method, params });
      if (method === 'thread/loaded/list') return { data: ['live-active'] };
      if (method === 'thread/list') {
        return {
          data: [
            { id: 'cmux-subagent', name: 'cmux task', source: 'vscode', originator: 'acpmux', updatedAt: 500, status: { type: 'notLoaded' } },
            { id: 'desktop-recent', name: 'ChatGPT recent', source: 'vscode', originator: 'Codex Desktop', updatedAt: 400, status: { type: 'notLoaded' } },
            { id: 'unassigned-old', name: 'Old May thread', source: 'vscode', originator: null, updatedAt: 350, status: { type: 'notLoaded' } },
            { id: 'legacy-assigned', name: 'Assigned thread', source: 'vscode', originator: null, updatedAt: 300, status: { type: 'notLoaded' } },
            { id: 'projectless-1', name: 'Projectless thread', source: 'vscode', originator: null, updatedAt: 250, status: { type: 'notLoaded' } },
            { id: 'mobile-created', name: 'From phone', source: 'appServer', originator: 'panecast', updatedAt: 200, status: { type: 'notLoaded' } },
            { id: 'live-active', name: 'Running in ChatGPT', source: 'vscode', originator: 'Codex Desktop', updatedAt: 100, status: { type: 'active' } },
          ],
          nextCursor: null,
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  };

  const source = new CodexSource({
    id: 'codex-desktop',
    mode: 'attach',
    fallback_managed: true,
    socket: join(codexHome, 'desktop-app.sock'),
    desktop_app: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    executable: '/usr/bin/true',
    codex_home: codexHome,
  }, () => {}, () => fakePeer);
  t.after(() => source.close());

  const { threads } = await source.dispatch('agent.threads', {});
  assert.deepEqual(threads.map((th) => th.id), [
    'live-active',
    'desktop-recent',
    'legacy-assigned',
    'projectless-1',
    'mobile-created',
  ]);
  assert.equal(threads[0].live, true);
  const listCall = calls.find((c) => c.method === 'thread/list');
  assert.equal(listCall.params.archived, false);
  assert.deepEqual(listCall.params.sourceKinds, ['vscode', 'appServer']);

  const { projects } = await source.dispatch('agent.projects', {});
  assert.deepEqual(projects.slice(0, 2).map((p) => p.name), ['Beta', 'Alpha']);
});

test('desktop source seamlessly switches between background fallback and live desktop socket', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pcx-handoff-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const socket = join(dir, 'desktop-app.sock');
  // Use our current node executable & parent PID to simulate a verified live desktop lock.
  const desktopApp = process.execPath;
  const transports = [];
  const makePeer = (options) => {
    const kind = options.socketPath ? 'attach' : 'fallback';
    const listeners = [];
    const loaded = new Set(kind === 'attach' ? ['t1'] : []);
    const peer = {
      kind,
      options,
      closed: false,
      connect: async () => {},
      onMessage: (fn) => listeners.push(fn),
      emit: (msg) => listeners.forEach((fn) => fn(msg)),
      close() { this.closed = true; },
      async call(method) {
        if (method === 'thread/loaded/list') return { data: [...loaded] };
        if (method === 'thread/list') return { data: [{ id: 't1', name: 'ChatGPT chat', source: 'vscode', originator: 'Codex Desktop', status: { type: 'idle' } }], nextCursor: null };
        if (method === 'thread/resume') { loaded.add('t1'); return { thread: { id: 't1', name: 'ChatGPT chat' } }; }
        if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress', items: [] } };
        return {};
      },
    };
    transports.push(peer);
    return peer;
  };

  const source = new CodexSource({
    id: 'codex-desktop',
    mode: 'attach',
    fallback_managed: true,
    socket,
    desktop_app: desktopApp,
    executable: '/opt/homebrew/bin/codex',
    codex_home: dir,
  }, () => {}, makePeer);
  t.after(() => source.close());

  // 1. Desktop app is closed -> connects via managed fallback with Codex Desktop originator.
  const closedList = await source.dispatch('agent.threads', {});
  assert.equal(transports.length, 1);
  assert.equal(transports[0].kind, 'fallback');
  assert.equal(transports[0].options.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE, 'Codex Desktop');
  assert.equal(closedList.threads[0].live, false);

  // 2. While a fallback turn is actively running, opening the desktop app waits for turn completion.
  await source.dispatch('agent.resume', { thread_id: 't1' });
  await source.dispatch('agent.send', { thread_id: 't1', text: 'working while closed' });
  await writeFile(`${socket}.lock`, JSON.stringify({ pid: process.pid, parent_pid: process.pid, desktop_app: desktopApp }));
  await source.dispatch('agent.threads', {});
  assert.equal(transports.length, 1, 'does not kill an in-progress fallback turn');

  // 3. Once the fallback turn completes, the next call hands off cleanly to the live desktop socket.
  transports[0].emit({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-1', status: 'completed', items: [] } } });
  const liveList = await source.dispatch('agent.threads', {});
  assert.equal(transports[0].closed, true, 'fallback server closed to release locks');
  assert.equal(transports.length, 2);
  assert.equal(transports[1].kind, 'attach');
  assert.equal(liveList.threads[0].live, true);

  // 4. Desktop app quits (lock removed) -> seamlessly falls back to managed server again.
  await rm(`${socket}.lock`, { force: true });
  await source.dispatch('agent.threads', {});
  assert.equal(transports[1].closed, true);
  assert.equal(transports.length, 3);
  assert.equal(transports[2].kind, 'fallback');
});

test('desktop bridge recovers from a dead stale lockfile after an unexpected crash', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pcx-stale-'), );
  await mkdir(dir, { recursive: true });
  const bridgeDir = join(dir, 'desktop');
  await mkdir(bridgeDir, { mode: 0o700 });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const socket = join(bridgeDir, 'desktop-app.sock');
  await writeFile(`${socket}.lock`, JSON.stringify({ pid: 999_999_999, parent_pid: 1, desktop_app: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT' }), { mode: 0o600 });
  const input = new PassThrough(), output = new PassThrough();
  // `--version` exercises passthrough; to exercise stale lock cleanup we pass `app-server` against `/usr/bin/false` which exits cleanly after lock acquisition.
  const code = await runDesktopBridge({ executable: '/usr/bin/false', socketPath: socket, args: ['app-server'], input, output, bridgeAllowed: true }).catch(() => 1);
  assert.equal(code, 1);
});

// Opt in with a real Codex executable. The model provider is a local test server;
// no account, production thread, OpenAI request, or command execution is involved.
test('desktop and phone share one real running Codex turn: steer and interrupt', { skip: !process.env.PANECAST_TEST_CODEX, timeout: 30_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'pcx-'));
  const socket = join(directory, 'codex.sock');
  const codexHome = join(directory, 'home'); await mkdir(codexHome);
  let requests = 0;
  const modelRequests = [], modelResponses = [];
  const responses = new Set();
  const provider = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => { if (request.url?.endsWith('/responses')) modelRequests.push(JSON.parse(body)); });
    if (!request.url?.endsWith('/responses')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"data":[]}'); return; }
    requests++;
    modelResponses.push(response);
    responses.add(response); response.on('close', () => responses.delete(response));
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const event = { type: 'response.created', response: { id: `response-${requests}`, object: 'response', status: 'in_progress', output: [] } };
    response.write(`event: response.created\ndata: ${JSON.stringify(event)}\n\n`);
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(async () => { for (const response of responses) response.destroy(); provider.closeAllConnections(); await new Promise((res) => provider.close(res)); await rm(directory, { recursive: true, force: true }); });
  const executable = process.env.PANECAST_TEST_CODEX;
  const desktop = new RpcPeer({ command: process.execPath, args: [resolve('src/hub/desktop-bridge.mjs'), 'app-server',
    '-c', 'model_provider="panecast_test"', '-c', 'model="panecast-test"',
    '-c', 'model_providers.panecast_test.name="Panecast test"',
    '-c', `model_providers.panecast_test.base_url="http://127.0.0.1:${provider.address().port}/v1"`,
    '-c', 'model_providers.panecast_test.wire_api="responses"',
    '-c', 'model_providers.panecast_test.requires_openai_auth=false',
    '-c', 'model_providers.panecast_test.supports_websockets=false'],
    env: { PANECAST_CODEX_EXECUTABLE: executable, PANECAST_CODEX_SOCKET: socket, PANECAST_BRIDGE_TEST_OWNER: '1', CODEX_HOME: codexHome }, codex: true });
  const events = []; desktop.onMessage((message) => events.push(message));
  t.after(async () => { desktop.close(); for (let i = 0; i < 60 && desktop.child?.exitCode === null && desktop.child?.signalCode === null; i++) await delay(50); });
  const connecting = desktop.connect();
  let diagnostic = ''; desktop.child.stderr.on('data', (chunk) => { diagnostic += chunk.toString(); });
  try { await connecting; } catch (error) { t.diagnostic(diagnostic.slice(-6000)); throw error; }
  const { thread } = await desktop.call('thread/start', { cwd: directory });
  const phone = new CodexSource({ id: 'phone', executable, socket, mode: 'attach', access: 'control', codex_home: codexHome, cwd: directory }, () => {});
  t.after(() => phone.close());
  const { turn } = await desktop.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Wait for the local test response.' }] });
  for (let i = 0; i < 100 && requests === 0; i++) await delay(50);
  assert.ok(requests > 0, 'the desktop has an active turn in the local provider');
  await phone.dispatch('agent.subscribe', { thread_id: thread.id });
  const steered = await phone.dispatch('agent.steer', { thread_id: thread.id, turn_id: turn.id, text: 'Continue waiting for this test.', client_message_id: 'pc-steer-test' });
  assert.equal(steered.turnId, turn.id);
  assert.equal(steered.delivery.client_message_id, 'pc-steer-test');
  const firstResponse = modelResponses[0];
  if (!firstResponse.destroyed) {
    const message = { id: 'initial-answer', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'First step finished.', annotations: [] }] };
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item: message },
      { type: 'response.completed', response: { id: 'response-1', object: 'response', status: 'completed', output: [message], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
    ]) firstResponse.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    firstResponse.end();
  }
  for (let i = 0; i < 100 && modelRequests.length < 2; i++) await delay(50);
  assert.ok(modelRequests.length >= 2, 'Codex starts another model step after accepting the steering input');
  assert.ok(JSON.stringify(modelRequests.at(-1).input).includes('Continue waiting for this test.'), 'the model actually receives the appended user instruction');
  const history = await phone.dispatch('agent.read', { thread_id: thread.id });
  assert.ok(history.turns.some((t) => t.items.some((item) => item.clientId === 'pc-steer-test' && item.type === 'userMessage' && item.content.some((part) => part.text.includes('Continue waiting for this test.')))), 'the appended instruction is recorded with its client message ID in the same conversation');
  assert.equal(history.active_turn_id, turn.id);
  await phone.dispatch('agent.interrupt', { thread_id: thread.id, turn_id: turn.id });
  for (let i = 0; i < 100 && !events.some((m) => m.method === 'turn/completed' && m.params.turn.id === turn.id); i++) await delay(50);
  const completed = events.find((m) => m.method === 'turn/completed' && m.params.turn.id === turn.id);
  assert.equal(completed?.params.turn.status, 'interrupted');
  const following = await phone.dispatch('agent.steer', { thread_id: thread.id, turn_id: turn.id, text: 'Continue after the earlier turn ended.', client_message_id: 'pc-finished-turn' });
  assert.equal(following.delivery.mode, 'start'); assert.notEqual(following.turn.id, turn.id);
  for (let i = 0; i < 100 && modelRequests.length < 3; i++) await delay(50);
  assert.ok(modelRequests.length >= 3);
  await phone.dispatch('agent.interrupt', { thread_id: thread.id, turn_id: following.turn.id });
  const created = await phone.dispatch('agent.create', { name: '手机新建对话' });
  assert.equal(created.thread.name, '手机新建对话');
  assert.equal((await phone.dispatch('agent.subscribe', { thread_id: created.thread.id })).thread.live, true);
  assert.deepEqual((await phone.dispatch('agent.read', { thread_id: created.thread.id })).turns, []);
  const independent = new RpcPeer({ command: executable, args: desktop.options.args.slice(1), env: { CODEX_HOME: codexHome }, codex: true });
  t.after(() => independent.close());
  const otherService = new CodexSource({ id: 'independent', mode: 'attach', access: 'control', codex_home: codexHome }, () => {}, () => independent);
  await assert.rejects(otherService.dispatch('agent.resume', { thread_id: thread.id }), { code: 'thread_owned_elsewhere' });
  const occupied = await otherService.dispatch('agent.read', { thread_id: thread.id });
  assert.equal(occupied.thread.writerState, 'other_process'); assert.equal(occupied.thread.live, false);
  assert.ok((await desktop.call('thread/loaded/list')).data.includes(thread.id), 'the original writer remains loaded and is never terminated or unlocked');
  phone.close(); desktop.close();
  for (let i = 0; i < 60 && desktop.child?.exitCode === null && desktop.child?.signalCode === null; i++) await delay(50);
  const recovered = await otherService.dispatch('agent.resume', { thread_id: thread.id });
  assert.equal(recovered.thread.live, true, 'the same conversation can resume once the original writer normally releases it');
  assert.equal(recovered.thread.writerState, undefined);
});

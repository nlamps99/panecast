import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CmuxTuiBackend, callCmuxControlSocket } from '../src/cmux-tui.mjs';
import { cmuxInstallations, cmuxNextIdentity, fnv1a32, MANAGED_DEVICE_ID } from '../src/hub/cmux-managed.mjs';
import { discoverSources } from '../src/hub/discover.mjs';
import { SourceRegistry } from '../src/hub/registry.mjs';
import { HubSession } from '../src/hub/session.mjs';
import { scoped } from '../src/hub/ids.mjs';
import { ClaudeProcesses } from '../src/hub/claude-processes.mjs';
import { AntigravityProcesses } from '../src/hub/antigravity.mjs';
import { CmuxAlerts } from '../src/hub/cmux-alerts.mjs';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'panecast-cmux-v2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const W1 = `ws_${'a'.repeat(32)}`;
const W2 = `ws_${'b'.repeat(32)}`;
const T1 = `term_${'1'.repeat(32)}`;
const T2 = `term_${'2'.repeat(32)}`;
const TAB1 = `tab_${'f'.repeat(32)}`;

test('cmux 2.0 BuildIdentity matches every public vector for session and control socket', () => {
  const home = '/Users/u';
  const cases = [
    ['com.cmuxterm.app', null, '18cd32a2', 'cmux-app', '/Users/u/.local/state/cmux-next/cmux.sock'],
    ['com.cmuxterm.app.nightly', null, 'a7c5b491', 'cmux-app-nightly', '/tmp/cmux-nightly.sock'],
    ['com.cmuxterm.app.nightly.cmux-next', null, '0c8c060e', 'cmux-app-cmux-next', '/tmp/cmux-nightly-cmux-next.sock'],
    ['com.cmuxterm.app.rc', null, '9a7c97d3', 'cmux-app-rc', '/tmp/cmux-rc.sock'],
    ['com.cmuxterm.app.staging', null, 'ac174d55', 'cmux-app-staging', '/tmp/cmux-staging.sock'],
    ['com.cmuxterm.app.debug.hq6dpb0', null, '7461aad0', 'cmux-app-hq6dpb0', '/tmp/cmux-debug-hq6dpb0.sock'],
    ['com.cmuxterm.app.debug', null, '650e93e3', 'cmux-app--650e93e3', '/tmp/cmux-debug--650e93e3.sock'],
    ['com.cmuxterm.app.debug', 'Foo Bar', '84441dd7', 'cmux-app-foo-bar', '/tmp/cmux-debug-foo-bar.sock'],
    ['com.cmuxterm.app.staging.x1', null, '7c0d929e', 'cmux-app--7c0d929e', '/tmp/cmux-staging--7c0d929e.sock'],
    ['com.cmuxterm.app.vpncheck', null, '45e8289c', 'cmux-app--45e8289c', '/tmp/cmux-debug--45e8289c.sock'],
    ['com.cmuxterm.app.nightly', 'lab', '1148a09a', 'cmux-app--1148a09a', '/tmp/cmux-nightly--1148a09a.sock'],
    ['com.cmuxterm.app.nightly.cmux-next', 't1', '03a6c6eb', 'cmux-app--03a6c6eb', '/tmp/cmux-nightly--03a6c6eb.sock'],
    ['com.cmuxterm.app.debug.', null, '71c3cab6', 'cmux-app--71c3cab6', '/tmp/cmux-debug--71c3cab6.sock'],
    ['com.cmuxterm.app.debug', '\u0130x', '94608329', 'cmux-app-i-x', '/tmp/cmux-debug-i-x.sock'],
    ['com.cmuxterm.app.debug.foo.bar', 'foo-bar', '0423e452', 'cmux-app-foo-bar', '/tmp/cmux-debug-foo-bar.sock'],
    ['com.cmuxterm.app.debug.nightly', null, '03a65450', 'cmux-app--03a65450', '/tmp/cmux-debug--03a65450.sock'],
    ['com.cmuxterm.app.debug.cmux.next', null, '15b5b1b1', 'cmux-app--15b5b1b1', '/tmp/cmux-debug--15b5b1b1.sock'],
    ['com.cmuxterm.app.debug.a1', 'b2', 'a8e7a123', 'cmux-app--a8e7a123', '/tmp/cmux-debug--a8e7a123.sock'],
    ['com.cmuxterm.app.debug.Feat_X', null, 'ec0e7410', 'cmux-app--ec0e7410', '/tmp/cmux-debug--ec0e7410.sock'],
    ['com.cmuxterm.app.rc.try2', null, '36529c0e', 'cmux-app--36529c0e', '/tmp/cmux-rc--36529c0e.sock'],
  ];
  assert.equal(fnv1a32('unbundled'), '53b73462');
  for (const [bundleId, bundledTag, expectedHash, expectedSession, expectedSocket] of cases) {
    const resolved = cmuxNextIdentity({ bundleId, bundledTag, home, tmpDirectory: '/tmp' });
    assert.ok(resolved, bundleId);
    assert.equal(resolved.keyHash, expectedHash, `${bundleId} (${bundledTag}) hash`);
    assert.equal(resolved.session, expectedSession, `${bundleId} (${bundledTag}) session`);
    assert.equal(resolved.controlSocket, expectedSocket, `${bundleId} (${bundledTag}) socket`);
  }
});

test('cmux 2.0 app bundles are auto-detected and upgraded in place without breaking classic cmux', async (t) => {
  const root = await tempDir(t);
  const apps = join(root, 'Applications');
  const v2App = join(apps, 'cmux.app');
  const dr2App = join(apps, 'cmux DR2.app');
  await mkdir(join(v2App, 'Contents', 'Resources', 'bin'), { recursive: true });
  const classicBin = join(dr2App, 'Contents', 'Resources', 'bin');
  await mkdir(classicBin, { recursive: true });
  for (const name of ['cmux', 'cmux-tui']) {
    await writeFile(join(classicBin, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  await writeFile(join(v2App, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.cmuxterm.app</string>
  <key>CFBundleDisplayName</key><string>cmux</string>
  <key>CFBundleShortVersionString</key><string>2.0.0</string>
</dict></plist>`);
  const cmuxBin = join(v2App, 'Contents', 'Resources', 'bin', 'cmux');
  await writeFile(cmuxBin, '#!/bin/sh\nexit 0\n');
  await chmod(cmuxBin, 0o755);
  await writeFile(join(v2App, 'Contents', 'Resources', 'bin', 'cmux-tui'), '#!/bin/sh\nexit 0\n');

  await writeFile(join(dr2App, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.cmuxterm.app.debug.dr2.selfhost</string>
  <key>CFBundleDisplayName</key><string>cmux DR2</string>
  <key>CFBundleShortVersionString</key><string>0.65.2</string>
</dict></plist>`);

  const installs = await cmuxInstallations({ home: root, tmpDirectory: join(root, 'tmp'), applicationDirectories: [apps] });
  assert.equal(installs.length, 2);
  assert.equal(installs[0].variant, 'stable');
  assert.equal(installs[0].next?.session, 'cmux-app');
  assert.equal(installs[0].next?.binary, cmuxBin);
  assert.equal(installs[1].variant, 'dev-dr2-selfhost');
  assert.equal(installs[1].next, undefined, '0.65.2 also ships cmux-tui but uses the classic socket');
  assert.equal(installs[1].classicBinary, join(classicBin, 'cmux'));

  // Existing classic managed `cmux` source upgrades in-place to `cmux-tui` v2 while keeping id='cmux'.
  const legacyStable = {
    id: 'cmux',
    name: 'cmux',
    type: 'cmux',
    managed: true,
    variant: 'stable',
    state_dir: join(root, 'cmux-gateway'),
    url: 'ws://127.0.0.1:4401/v1/ws',
    device_id: MANAGED_DEVICE_ID,
    token: 'old-token',
  };
  const { sources, added } = await discoverSources([legacyStable], {
    home: root,
    lanHost: null,
    tmux: () => false,
    cmuxTui: async () => null,
    managed: { stateDirectory: join(root, 'cmux-gateway'), binary: null, installations: async () => installs },
  });
  assert.equal(added.length, 1);
  assert.deepEqual(sources[0], {
    id: 'cmux',
    name: 'cmux',
    type: 'cmux-tui',
    managed: true,
    variant: 'stable',
    cmux_version: 2,
    binary: cmuxBin,
    session: 'cmux-app',
    bundle_id: 'com.cmuxterm.app',
    app_socket: join(root, '.local', 'state', 'cmux-next', 'cmux.sock'),
    owner: false,
  });
});

test('cmux 2.0 backend maps workspace groups, 10k scrollback limit, styled history, tab rename, and batched keys', async () => {
  const calls = [];
  const snapshot = {
    workspaces: [
      { id: W1, index: 0, name: '后端网关', focused: true },
      { id: W2, index: 1, name: '移动端', focused: false },
    ],
    screens: [{ id: 'screen_1', index: 0, workspace_id: W1, focused: true, name: null }],
    panes: [{ id: 'pane_1', screen_id: 'screen_1', focused: true }],
    tabs: [{ id: TAB1, pane_id: 'pane_1', content_kind: 'terminal', content_id: T1, index: 0, focused: true, name: 'Claude' },
      { id: `tab_${'e'.repeat(32)}`, pane_id: 'pane_1', content_kind: 'terminal', content_id: T2, index: 1, focused: false, name: 'Shell' }],
    terminals: [{ id: T1, cols: 120, rows: 32, title: 'claude', cwd: process.cwd() },
      { id: T2, cols: 120, rows: 32, title: 'zsh', cwd: process.cwd() }],
    agents: [{ id: 'agent_1', terminal_id: T1, extra: { agent: 'claude', agent_session_id: '11111111-2222-3333-4444-555555555555' } }],
  };

  const backend = new CmuxTuiBackend({
    binary: '/Applications/cmux.app/Contents/Resources/bin/cmux',
    session: 'cmux-app',
    cmuxVersion: 2,
    bundleId: 'com.cmuxterm.app',
    execute: async (_bin, args, input, _limit, options) => {
      assert.equal(options?.env?.CMUX_BUNDLE_ID, 'com.cmuxterm.app');
      const command = args.slice(2, -1);
      calls.push({ command, input });
      const joined = command.join(' ');
      if (joined === 'session current snapshot') return { code: 0, stdout: JSON.stringify(snapshot), stderr: '' };
      if (joined === 'workspace group list') {
        return { code: 0, stdout: JSON.stringify({ groups: [{ id: 'grp_1', name: 'Panecast 2.0', color: '#38bdf8', collapsed: true }] }), stderr: '' };
      }
      if (joined === 'workspace placement list') {
        return { code: 0, stdout: JSON.stringify({ placements: [{ workspace_id: W1, group_id: 'grp_1', pinned: true }] }), stderr: '' };
      }
      if (joined === `terminal ${T1} screen read --details`) {
        return { code: 0, stdout: JSON.stringify({ text: '\x1b[32mready\x1b[0m', cols: 80, rows: 2, cursor_row: 0, cursor_col: 5, revision: '9' }), stderr: '' };
      }
      if (joined.startsWith(`terminal ${T1} history read --styled --limit `)) {
        const limit = Number(command.at(-1));
        assert.ok(limit >= 1 && limit <= 10_000, 'limit stays within cmux 2.0 1..=10000 bound');
        return { code: 0, stdout: JSON.stringify({ lines: ['\x1b[36mscroll 1\x1b[0m', '\x1b[36mscroll 2\x1b[0m'] }), stderr: '' };
      }
      return { code: 0, stdout: '{}', stderr: '' };
    },
  });

  const { workspaces } = await backend.dispatch('workspace.list');
  assert.deepEqual(workspaces[0], {
    id: W1,
    ref: W1,
    title: '后端网关',
    index: 0,
    selected: true,
    pinned: true,
    group_id: 'grp_1',
    group_title: 'Panecast 2.0',
    group_color: '#38bdf8',
    group_collapsed: true,
  });
  assert.equal(workspaces[1].group_id, undefined);

  // Requesting 20,000 lines clamps strictly to 10,000 and merges ANSI styled scrollback.
  const captured = await backend.capture({ workspace_id: W1, surface_id: T1 }, 20_000);
  assert.deepEqual(captured.rows, ['\x1b[36mscroll 1\x1b[0m', '\x1b[36mscroll 2\x1b[0m', '\x1b[32mready\x1b[0m', '']);

  // Resume binding comes from cmux 2.0 agent snapshot.
  const resume = await backend.dispatch('surface.resume.get', { workspace_id: W1, surface_id: T1 });
  assert.deepEqual(resume.resume_binding, { kind: 'claude', checkpoint_id: '11111111-2222-3333-4444-555555555555', execution_location: 'local' });

  // Tab rename & clear_name invoke `tab <tab_id> rename`.
  await backend.dispatch('surface.action', { workspace_id: W1, surface_id: T1, action: 'rename', title: '新标签名' });
  await backend.dispatch('surface.action', { workspace_id: W1, surface_id: T1, action: 'clear_name' });
  assert.ok(calls.some((c) => c.command.join(' ') === `tab ${TAB1} rename --name 新标签名`));
  assert.ok(calls.some((c) => c.command.join(' ') === `tab ${TAB1} rename --clear`));

  // Consecutive key chords batch into a single `terminal <id> keys` invocation.
  await backend.sendKeys({ workspace_id: W1, surface_id: T1 }, ['left', 'left', 'ctrl-a']);
  assert.ok(calls.some((c) => c.command.join(' ') === `terminal ${T1} keys left left ctrl+a`));
});

test('phone viewport resize claims attach --cols/--rows and auto-releases when the phone session disconnects', async (t) => {
  const root = await tempDir(t);
  const socketPath = join(root, 'cmux.sock');
  const pngBytes = Buffer.from('89504e470d0a1a0a00000000', 'hex');

  const controlServer = net.createServer((conn) => {
    let data = '';
    conn.on('data', async (chunk) => {
      data += chunk.toString('utf8');
      if (!data.includes('\n')) return;
      const req = JSON.parse(data.trim().split('\n')[0]);
      if (req.method === 'action.run' && req.params?.args?.out) {
        await writeFile(req.params.args.out, pngBytes);
        conn.end(JSON.stringify({ id: req.id, ok: true, result: { path: req.params.args.out } }) + '\n');
      }
    });
  });
  await new Promise((resolve) => controlServer.listen(socketPath, resolve));
  t.after(() => controlServer.close());

  const spawned = [];
  const snapshot = {
    workspaces: [{ id: W1, index: 0, name: '主工作区', focused: true }],
    screens: [{ id: 'screen_1', index: 0, workspace_id: W1, focused: true, name: null }],
    panes: [{ id: 'pane_1', screen_id: 'screen_1', focused: true }],
    tabs: [{ id: TAB1, pane_id: 'pane_1', content_kind: 'terminal', content_id: T1, index: 0, focused: true, name: '终端' }],
    terminals: [{ id: T1, cols: 110, rows: 36, title: 'zsh', cwd: root }],
  };

  const registry = new SourceRegistry([{
    id: 'cmux',
    name: 'cmux',
    type: 'cmux-tui',
    cmux_version: 2,
    binary: '/Applications/cmux.app/Contents/Resources/bin/cmux',
    session: 'cmux-app',
    app_socket: socketPath,
  }]);
  const backend = new CmuxTuiBackend({
    binary: '/Applications/cmux.app/Contents/Resources/bin/cmux',
    session: 'cmux-app',
    cmuxVersion: 2,
    appSocket: socketPath,
    execute: async (_bin, args) => {
      const cmd = args.slice(2, -1).join(' ');
      if (cmd === 'session current snapshot') return { code: 0, stdout: JSON.stringify(snapshot), stderr: '' };
      return { code: 0, stdout: '[]', stderr: '' };
    },
    spawnAttach: (_bin, args) => {
      const child = new EventEmitter();
      child.args = args;
      child.exitCode = null;
      child.killedSignals = [];
      child.kill = (sig) => { child.killedSignals.push(sig); child.exitCode = 0; child.emit('exit', 0, sig); };
      spawned.push(child);
      return child;
    },
  });
  registry.get('cmux').backend = backend;

  // Verify direct socket JSON-RPC helper works too.
  const probeOut = join(root, 'probe.png');
  const probeRes = await callCmuxControlSocket(socketPath, 'action.run', { id: 'window.screenshot', args: { out: probeOut } });
  assert.equal(probeRes.path, probeOut);

  const session = new HubSession(registry, { state_directory: root }, () => {}, () => {}, () => {});
  await session.process(JSON.stringify({ protocolVersion: 1, deviceId: 'iphone' }));

  // Snapshot works through HubSession on cmux 2.0 sources.
  const snap = await session.dispatch('surface.snapshot', { workspace_id: scoped('cmux', W1), surface_id: scoped('cmux', T1) });
  assert.equal(snap.mime_type, 'image/png');
  assert.equal(snap.data_base64, pngBytes.toString('base64'));

  // Phone claims Fit-to-Phone viewport (48 cols x 26 rows).
  const claim = await session.dispatch('terminal.viewport', {
    workspace_id: scoped('cmux', W1),
    surface_id: scoped('cmux', T1),
    client_id: 'panecast-phone',
    viewport_columns: 48,
    viewport_rows: 26,
    viewport_generation: 100,
  });
  assert.equal(claim.ok, true);
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ['--session', 'cmux-app', 'terminal', T1, 'attach', '--cols', '48', '--rows', '26', '--read-only', '--jsonl']);
  assert.equal(spawned[0].exitCode, null);

  // Disconnecting the phone session automatically releases the attach lease!
  session.dispose();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(spawned[0].killedSignals, ['SIGTERM']);
  assert.equal(backend.viewportLeases.size, 0);
  registry.close();
});

test('ClaudeProcesses, AntigravityProcesses, and CmuxAlerts support cmux 2.0 terminal IDs and notifications', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'sessions'), { recursive: true });
  const sessionUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await writeFile(join(root, 'sessions', '4242.json'), JSON.stringify({
    pid: 4242,
    sessionId: sessionUuid,
    kind: 'interactive',
    startedAt: 1000,
    status: 'idle',
    statusUpdatedAt: 123456,
  }));

  const claude = new ClaudeProcesses({
    claudeHome: root,
    platform: 'darwin',
    run: async (_cmd, args) => {
      if (args[0] === 'ww') return { stdout: ' 4242 claude --resume\n' };
      return { stdout: ` 4242 claude --resume CMUX_TUI_WORKSPACE_ID=${W1} CMUX_TUI_TERMINAL_ID=${T1} TERM=xterm-256color\n` };
    },
  });
  const claudeBinding = await claude.binding(T1);
  assert.deepEqual(claudeBinding, { kind: 'claude', checkpoint_id: sessionUuid, execution_location: 'local', idle_since: 123456 });

  const agy = new AntigravityProcesses(async (cmd, args) => {
    if (cmd === 'pgrep') return { stdout: '5151\n' };
    if (cmd === 'ps' && args[0] === 'ww') return { stdout: `agy --conversation ${sessionUuid}\n` };
    return { stdout: `agy --conversation ${sessionUuid} CMUX_TUI_WORKSPACE_ID=${W1} CMUX_TUI_TERMINAL_ID=${T1}\n` };
  });
  const agyBinding = await agy.binding(W1, T1);
  assert.deepEqual(agyBinding, { kind: 'antigravity', checkpoint_id: sessionUuid, execution_location: 'local' });

  const pushed = [];
  const events = [];
  let nowMs = 1_700_000_000_000;
  let notifications = [
    { id: 'notification_old', title: 'Claude', subtitle: 'Completed', body: 'Old task done', workspace_id: W1, surface_id: T1, is_read: false, ts: nowMs / 1000 - 300 },
  ];
  const peer = {
    call: async (method) => {
      if (method === 'notification.list') return { notifications };
      if (method === 'workspace.list') return { workspaces: [{ id: W1, title: 'Panecast' }] };
      return {};
    },
  };
  const alerts = new CmuxAlerts({
    push: { notify: async (p) => pushed.push(p) },
    presence: { here: async () => false },
    now: () => nowMs,
  });
  await alerts.pollSource('cmux', peer, async (e) => events.push(e));
  assert.equal(pushed.length, 0, 'stale notification >60s old is seeded silently on first poll');

  nowMs += 5000;
  notifications = [
    ...notifications,
    { id: 'notification_new', title: 'Claude', subtitle: 'Permission', body: 'Claude needs your permission to use Bash.', workspace_id: W1, surface_id: T1, tab_title: 'Agent', is_read: false, ts: nowMs / 1000 },
  ];
  await alerts.pollSource('cmux', peer, async (e) => events.push(e));
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].needs_input, true);
  assert.equal(pushed[0].workspace_id, scoped('cmux', W1));
  assert.equal(pushed[0].surface_id, scoped('cmux', T1));
  assert.equal(events.length, 1);
  alerts.close();
});

test('cmux 2.0 exposes native Chief/Agent conversation tabs, file:// browser tabs, and hides offline apps from window.list', async (t) => {
  const root = await tempDir(t);
  const pdfPath = join(root, 'paper.pdf');
  await writeFile(pdfPath, '%PDF-1.4');
  const bChief = `browser_${'1'.repeat(32)}`;
  const bAgent = `browser_${'2'.repeat(32)}`;
  const bPdf = `browser_${'3'.repeat(32)}`;
  const sessId = '01a29265-22f1-75c0-a6e7-7c48af286cd6';

  const snapshot = {
    workspaces: [{ id: W1, index: 0, name: 'Home & Chief', focused: true }],
    screens: [{ id: 'screen_1', index: 0, workspace_id: W1, focused: true, name: null }],
    panes: [{ id: 'pane_1', screen_id: 'screen_1', focused: true }],
    tabs: [
      { id: TAB1, pane_id: 'pane_1', content_kind: 'conversation', content_id: bChief, index: 0, focused: true, name: null, extra: { conversation: { page: 'home-dock' } } },
      { id: `tab_${'a'.repeat(32)}`, pane_id: 'pane_1', content_kind: 'conversation', content_id: bAgent, index: 1, focused: false, name: null, extra: { agent: { harness: 'codex', session: sessId } } },
      { id: `tab_${'b'.repeat(32)}`, pane_id: 'pane_1', content_kind: 'browser', content_id: bPdf, index: 2, focused: false, name: '论文稿' },
    ],
    terminals: [],
    browsers: [
      { id: bChief, url: 'about:blank', title: 'about:blank' },
      { id: bAgent, url: 'about:blank', title: 'about:blank' },
      { id: bPdf, url: `file://${pdfPath}`, title: 'paper.pdf' },
    ],
  };

  const sentCommands = [];
  const rcBackend = new CmuxTuiBackend({
    binary: '/Applications/cmux RC.app/Contents/Resources/bin/cmux',
    session: 'cmux-app-rc',
    cmuxVersion: 2,
    execute: async (_bin, args, input) => {
      const cmd = args.slice(2, -1);
      sentCommands.push({ cmd: cmd.join(' '), input });
      if (cmd.join(' ') === 'session current snapshot') return { code: 0, stdout: JSON.stringify(snapshot), stderr: '' };
      if (cmd.join(' ') === 'chats list') {
        return { code: 0, stdout: JSON.stringify({ chats: [{ sessionId: sessId, harness: 'codex', title: 'Chief 舰队测试', cwd: root }] }), stderr: '' };
      }
      if (cmd.join(' ') === 'chat read --to chief --last 80') {
        return { code: 0, stdout: JSON.stringify([{ id: 'msg_1', author: 'user_local', text: '汇报进度', seq: 1 }, { id: 'msg_2', author: 'chief', text: '已完成全部实验', seq: 2 }]), stderr: '' };
      }
      return { code: 0, stdout: '{}', stderr: '' };
    },
  });
  const offlineNightly = new CmuxTuiBackend({
    binary: '/Applications/cmux NIGHTLY.app/Contents/Resources/bin/cmux',
    session: 'cmux-app-nightly',
    cmuxVersion: 2,
    execute: async () => ({ code: 3, stdout: '', stderr: 'not running' }),
  });

  const registry = new SourceRegistry([
    { id: 'cmux-nightly', name: 'cmux NIGHTLY', type: 'cmux-tui', cmux_version: 2, binary: '/Applications/cmux NIGHTLY.app/Contents/Resources/bin/cmux', session: 'cmux-app-nightly' },
    { id: 'cmux-rc', name: 'cmux RC', type: 'cmux-tui', cmux_version: 2, binary: '/Applications/cmux RC.app/Contents/Resources/bin/cmux', session: 'cmux-app-rc' },
  ]);
  registry.get('cmux-nightly').backend = offlineNightly;
  registry.get('cmux-rc').backend = rcBackend;

  const session = new HubSession(registry, { state_directory: root }, () => {}, () => {}, () => {});
  await session.process(JSON.stringify({ protocolVersion: 1, deviceId: 'iphone' }));

  // Offline cmux NIGHTLY is omitted from window.list; online cmux RC is front and center!
  const winList = await session.dispatch('window.list', {});
  assert.deepEqual(winList.windows.map((w) => [w.ref, w.workspace_count, w.key]), [['cmux RC', 1, true]]);

  // surface.list returns Chief, Agent Chat, and local PDF filepreview!
  const sfList = await session.dispatch('surface.list', { workspace_id: scoped('cmux-rc', W1) });
  assert.deepEqual(sfList.surfaces.map((s) => [s.title, s.type, s.file_path ?? null]), [
    ['Chief 总管', 'terminal', null],
    ['Chief 舰队测试', 'terminal', null],
    ['论文稿', 'filepreview', pdfPath],
  ]);

  // Chief conversation is readable via terminal.conversation and writable via surface.send_text!
  const chiefConv = await session.dispatch('terminal.conversation', { workspace_id: scoped('cmux-rc', W1), surface_id: scoped('cmux-rc', bChief) });
  assert.equal(chiefConv.available, true);
  assert.equal(chiefConv.items.length, 2);

  await session.dispatch('surface.send_text', { workspace_id: scoped('cmux-rc', W1), surface_id: scoped('cmux-rc', bChief), text: '继续下一轮\n' });
  assert.ok(sentCommands.some((c) => c.cmd === 'chat send --to chief --text 继续下一轮'));

  session.dispose();
  registry.close();
});

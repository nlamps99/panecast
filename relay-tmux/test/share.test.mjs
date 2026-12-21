import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile, symlink, realpath, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { createHub } from '../src/hub/server.mjs';
import { createTmuxRelay } from '../src/server.mjs';
import { scoped } from '../src/hub/ids.mjs';
import * as relayServer from '../src/server.mjs';
import { HubSession } from '../src/hub/session.mjs';

// The same tests run on gateways with and without batched input and transcripts.
const batchedInput = typeof relayServer.inputItems === 'function';
const conversationBatch = typeof HubSession.prototype.conversationBatch === 'function';
import { guestText, guestKey, guestPaste } from '../src/hub/guest-session.mjs';
import { shareConversationBinding } from '../src/hub/share-binding.mjs';
import { ShareViewports } from '../src/hub/share-viewport.mjs';
import { addShareTerminal, adoptShareTerminals, decodeShareKey, encodeShareKey, PROMPT_HOOK, shareCLI, shareCommand, shareDirectory, shareSettings, ShareStore, BrokerGuests, validName, withPromptHook, withShareModel } from '../src/hub/share.mjs';
import { spawn } from 'node:child_process';

/** A cmux relay with two workspaces of two terminals each. */
async function cmux(t) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(async () => { for (const ws of server.clients) ws.terminate(); await new Promise((resolve) => server.close(resolve)); });
  const calls = [];
  // Terminals made with surface.create, and terminals closed, per workspace.
  const fx = { calls, methods: [], added: { $0: [], $1: [] }, closed: new Set(), created: 0,
    // Grid sizes as cmux sizes them itself: %0 is shown alone in the window, %1 kept a split's width, new terminals start in the background.
    natural: { '%0': { columns: 156, rows: 47 }, '%1': { columns: 77, rows: 47 }, '%9': { columns: 156, rows: 47 } }, reports: new Map(), viewport: true };
  const grid = (id) => fx.reports.get(id) ?? fx.natural[id] ?? { columns: 99, rows: 35 };
  fx.grid = grid;
  server.on('connection', (ws) => ws.on('message', (raw) => {
    const m = JSON.parse(raw); if (!m.method) return;
    calls.push(m);
    let result = {};
    if (m.method === 'system.capabilities') result = { methods: fx.methods };
    if (m.method === 'relay.info') result = { max_message_bytes: 1024, max_upload_bytes: 1024 };
    if (m.method === 'window.list') result = { windows: [{ id: 'w1' }, { id: 'w2' }] };
    if (m.method === 'workspace.list') result = m.params.window_id === 'w2'
      ? { workspaces: [{ id: '$1', title: 'shared paper' }] } : { workspaces: [{ id: '$0', title: 'private work', selected: true }] };
    if (m.method === 'surface.list') {
      const ids = [m.params.workspace_id === '$1' ? '%1' : '%0', '%9', ...(fx.added[m.params.workspace_id] ?? [])].filter((id) => !fx.closed.has(id));
      result = { surfaces: ids.map((id, index) => ({ id, ref: `surface:${id.slice(1)}`, type: 'terminal', title: id === '%9' ? 'b' : 'a', pane_ref: 'pane:1', selected_in_pane: index === 0 })) };
    }
    if (m.method === 'terminal.viewport') {
      if (!fx.viewport) { ws.send(JSON.stringify({ id: m.id, ok: false, error: { code: 'method_not_found', message: 'Unknown method' } })); return; }
      const id = m.params.surface_id;
      if (m.params.clear) fx.reports.delete(id);
      else if (m.params.client_id) fx.reports.set(id, { columns: m.params.viewport_columns, rows: m.params.viewport_rows });
      result = { workspace_id: m.params.workspace_id, surface_id: id, ...(m.params.clear ? {} : grid(id)) };
    }
    if (m.method === 'project.list') result = { root: fx.projectRoot, path: m.params.path, entries: [] };
    if (m.method === 'surface.create') { const id = `%${100 + fx.created++}`; fx.added[m.params.workspace_id]?.push(id); result = { surface_id: id, workspace_id: m.params.workspace_id, type: 'terminal' }; }
    if (m.method === 'surface.close') fx.closed.add(m.params.surface_id);
    if (m.method === 'surface.subscribe') ws.send(JSON.stringify({ type: 'screen.full', surface_id: m.params.surface_id, rev: 1, rows: ['claude'], cols: 80, rowsCount: 1, cursor: { x: 0, y: 0 } }));
    ws.send(JSON.stringify({ id: m.id, ok: true, result }));
  }));
  return Object.assign(fx, { url: `ws://127.0.0.1:${server.address().port}`, sent: () => calls.filter((c) => /send_(text|key)/.test(c.method)) });
}

/** Stands in for the broker: opens sessions on the hub's tunnel and collects replies. */
async function broker(t) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(async () => { for (const ws of server.clients) ws.terminate(); await new Promise((resolve) => server.close(resolve)); });
  const frames = [];
  let tunnel, request;
  server.on('connection', (ws, req) => { tunnel = ws; request = req; ws.on('message', (raw) => frames.push(JSON.parse(raw))); });
  let next = 0;
  const fx = {
    frames,
    url: `http://127.0.0.1:${server.address().port}`,
    get request() { return request; },
    async ready() { for (let i = 0; i < 200 && !tunnel; i++) await delay(10); assert.ok(tunnel, 'hub connected to the broker'); },
    open(session, deviceId, guest) {
      tunnel.send(JSON.stringify({ type: 'session.open', session_id: session, device_id: deviceId, ...(guest ? { guest } : {}) }));
      tunnel.send(JSON.stringify({ type: 'session.text', session_id: session, text: JSON.stringify({ deviceId, protocolVersion: 1, appVersion: 'test' }) }));
    },
    async call(session, method, params = {}) {
      const id = `r${++next}`;
      tunnel.send(JSON.stringify({ type: 'session.text', session_id: session, text: JSON.stringify({ id, method, params }) }));
      for (let i = 0; i < 300; i++) {
        for (const frame of frames) {
          if (frame.session_id !== session) continue;
          if (frame.type === 'session.close') throw Object.assign(new Error('session closed'), { code: 'closed' });
          const message = JSON.parse(frame.text);
          if (message.id === id) { if (!message.ok) throw Object.assign(new Error(message.error.message), { code: message.error.code }); return message.result; }
        }
        await delay(10);
      }
      throw new Error(`no reply to ${method}`);
    },
    end(session) { tunnel.send(JSON.stringify({ type: 'session.close', session_id: session })); },
    texts(session) { return frames.filter((f) => f.session_id === session && f.type === 'session.text').map((f) => JSON.parse(f.text)); },
    closed(session) { return frames.some((f) => f.session_id === session && f.type === 'session.close'); },
  };
  return fx;
}

const SHARE = { id: 's1', name: '论文', directory: '/tmp/paper', source_id: 'cmux', workspace_id: '$1', surface_id: '%1', created_at: '', revoked_at: null, prompt_hook: true,
  guests: [{ device_id: 'guest-a', label: '同学', created_at: '', revoked_at: null }] };

async function setup(t, shares = [SHARE], options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'panecast-share-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const upstream = await cmux(t), relay = await broker(t);
  const store = new ShareStore(join(directory, 'state', 'shares', 'shares.json'));
  if (shares) await store.write(structuredClone(shares));
  const hub = await createHub({ state_directory: join(directory, 'state'), port: 0, broker: { url: relay.url, relay_id: 'home', relay_token: 'relay-secret' },
    sources: [{ id: 'cmux', type: 'cmux', name: 'cmux', enabled: true, access: 'control', url: upstream.url, token: 'upstream-secret', device_id: 'hub' }] }, options);
  await hub.start(); t.after(() => hub.close());
  await relay.ready();
  return { directory, upstream, relay, store, hub };
}

const own = { workspace_id: scoped('cmux', '$1'), surface_id: scoped('cmux', '%1') };

test('the hub asks the broker for guests only because it confines them', async (t) => {
  const { relay } = await setup(t);
  assert.equal(new URL(relay.request.url, 'http://x').searchParams.get('features'), 'guest-sessions');
});

test('a guest sees one source, one workspace and one terminal', async (t) => {
  const { relay } = await setup(t);
  relay.open('g', 'guest-a', { share_id: 's1' });
  const sources = await relay.call('g', 'source.list');
  assert.deepEqual(sources.sources.map((s) => [s.id, s.name, s.status, s.capabilities.create]), [['cmux', '论文', 'online', false]]);
  assert.equal(JSON.stringify(sources).includes('upstream-secret'), false);
  const info = await relay.call('g', 'relay.info');
  assert.deepEqual(info.share, { id: 's1', name: '论文', ...own, max_terminals: 5, terminal_agents: ['claude'], files: { list: true, tree: true, read: true, links: true, upload: true, ...(process.platform === 'darwin' ? { sync: true } : {}) } });
  const { windows } = await relay.call('g', 'window.list');
  assert.equal(windows.length, 1);
  const listing = await relay.call('g', 'workspace.list', { window_id: windows[0].id });
  assert.deepEqual(listing.workspaces.map((w) => [w.id, w.title]), [[own.workspace_id, 'shared paper']]);
  const { surfaces } = await relay.call('g', 'surface.list', { workspace_id: own.workspace_id });
  assert.deepEqual(surfaces.map((s) => s.id), [own.surface_id]);
  assert.deepEqual((await relay.call('g', 'relay.snippets')).snippets, []);
  const requests = [own, { workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0') }];
  if (conversationBatch) {
    const batch = await relay.call('g', 'terminal.conversation.batch', { requests });
    assert.deepEqual(batch.results.map((r) => r.ok ? 'ok' : r.error.code), ['ok', 'forbidden']);
  } else await assert.rejects(relay.call('g', 'terminal.conversation.batch', { requests }), { code: 'method_not_found' });
  await relay.call('g', 'surface.subscribe', own);
  assert.ok(relay.texts('g').some((m) => m.type === 'screen.full' && m.surface_id === own.surface_id));
});

test('a guest cannot reach any other terminal or management call', async (t) => {
  const { relay, upstream } = await setup(t);
  relay.open('g', 'guest-a', { share_id: 's1' });
  const other = { workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0') };
  // %9 is a terminal the owner opened in the shared workspace.
  const owners = { ...own, surface_id: scoped('cmux', '%9') };
  for (const [method, params] of [
    ['surface.subscribe', other], ['surface.subscribe', owners], ['surface.history', other],
    ['surface.send_text', { ...other, text: 'hi' }], ['surface.list', { workspace_id: other.workspace_id }], ['terminal.conversation', other],
    ['workspace.create', { source_id: 'cmux', title: 'x' }], ['workspace.close', { workspace_id: own.workspace_id }], ['surface.close', owners], ['surface.close', other],
    ['surface.create', { workspace_id: other.workspace_id }], ['surface.create', { workspace_id: own.workspace_id, type: 'browser', url: 'https://example.com' }],
    ['surface.create', { workspace_id: own.workspace_id, pane_id: scoped('cmux', '%0') }], ['workspace.rename', { workspace_id: own.workspace_id, title: 'x' }],
    ['file.upload', { ...other, data_base64: 'aGk=' }], ['notification.create', own], ['project.read', { ...own, path: 'a.txt' }], ['project.list', own], ['project.file.link', { ...own, path: 'a.txt' }], ['project.read', { ...own, path: 'a.txt' }], ['agent.threads', { source_id: 'cmux' }],
    ['workspace.list', { source_id: 'other' }], ['surface.subscribe', { ...own, pane_id: scoped('cmux', '%0') }],
    ['surface.action', { ...own, action: 'rename', title: '改名' }], ['surface.action', { ...own, action: 'clear_name' }],
  ]) await assert.rejects(relay.call('g', method, params), { code: 'forbidden' }, method);
  assert.equal(upstream.calls.some((c) => c.params?.surface_id === '%0' || c.params?.surface_id === '%9' || /create|close|rename/.test(c.method)), false);
});

test('a guest coming back to a terminal gets its screen again, also from apps that unsubscribe by terminal only', async (t) => {
  const { upstream, relay } = await setup(t);
  relay.open('g', 'guest-a', { share_id: 's1' });
  await relay.call('g', 'surface.subscribe', { ...own, lines: 120 });
  await relay.call('g', 'surface.unsubscribe', { surface_id: own.surface_id });
  await relay.call('g', 'surface.unsubscribe', own);
  assert.deepEqual(upstream.calls.filter((c) => c.method === 'surface.unsubscribe').map((c) => c.params.surface_id), ['%1', '%1']);
  await assert.rejects(relay.call('g', 'surface.unsubscribe', { surface_id: scoped('cmux', '%9') }), { code: 'forbidden' });
  await assert.rejects(relay.call('g', 'surface.unsubscribe', {}), { code: 'forbidden' });
});

test('a guest types and edits freely, with ! kept out of shell mode', async (t) => {
  const { relay, upstream } = await setup(t);
  relay.open('g', 'guest-a', { share_id: 's1' });
  for (const text of ['把第三章改得简洁一些，引用 src/paper.tex', '谢谢!', '/add-dir /Users', '第一行\n第二行\t缩进']) await relay.call('g', 'surface.send_text', { ...own, text });
  const keys = ['enter', 'ctrl-c', 'backspace', 'delete', 'tab', 'shift-tab', 'home', 'end', 'ctrl-u', 'ctrl-w', 'ctrl-d', 'ctrl-s', 'alt-b', 'alt-backspace', 'alt-p', 'f5', 'ctrl-shift-_'];
  for (const key of keys) await relay.call('g', 'surface.send_key', { ...own, key });
  // Escapes could spell any key or end a paste; these keys reach past the window.
  for (const text of ['\u001b[201~', 'a\u001b[103;5u', 'tab\u0008', 'bell\u0007', '']) {
    await assert.rejects(relay.call('g', 'surface.send_text', { ...own, text }), (error) => /guest_|invalid_params/.test(error.code), JSON.stringify(text));
  }
  for (const key of ['ctrl-g', 'ctrl-shift-g', 'ctrl-v', 'ctrl-alt-v', 'ctrl-z', 'ctrl-r', 'ctrl-y', 'alt-y', 'cmd-v', 'cmd-w', 'meta-q', '!', 'shift-1', 'alt-!', 'ctrl-\u0007']) {
    await assert.rejects(relay.call('g', 'surface.send_key', { ...own, key }), { code: 'guest_key' }, key);
  }
  if (batchedInput) {
    await relay.call('g', 'surface.input', { ...own, items: [{ text: '再改一下结论' }, { key: 'enter' }] });
    // Without terminal.paste a typed line gets ！; keys and edits go through.
    await relay.call('g', 'surface.input', { ...own, items: [{ text: 'if (!done) 继续' }, { key: 'enter' }] });
    await relay.call('g', 'surface.input', { ...own, items: [{ text: 'ab' }, { key: 'backspace' }, { key: 'tab' }] });
    for (const items of [[{ text: 'ok' }, { key: 'ctrl-g' }], [{ text: 'x\u001b' }]]) {
      await assert.rejects(relay.call('g', 'surface.input', { ...own, items }), (error) => /guest_/.test(error.code), JSON.stringify(items));
    }
  } else await assert.rejects(relay.call('g', 'surface.input', { ...own, items: [{ text: 'hi' }] }), { code: 'method_not_found' });
  await assert.rejects(relay.call('g', 'surface.input', { workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0'), items: [{ text: 'hi' }] }), { code: 'forbidden' });
  await assert.rejects(relay.call('g', 'terminal.paste', { ...own, text: 'a\u001b[201~', submit_key: 'return' }), { code: 'guest_input' });
  await assert.rejects(relay.call('g', 'terminal.paste', { ...own, text: 'ok', submit_key: 'tab' }), { code: 'invalid_params' });
  assert.deepEqual(upstream.sent().map((c) => c.params.text ?? c.params.key), [
    '把第三章改得简洁一些，引用 src/paper.tex', '谢谢！', '/add-dir /Users', '第一行\n第二行\t缩进', ...keys,
    ...(batchedInput ? ['再改一下结论', 'enter', 'if (！done) 继续', 'enter', 'ab', 'backspace', 'tab'] : []),
  ]);
  assert.ok(upstream.sent().every((c) => c.params.workspace_id === '$1' && c.params.surface_id === '%1'));
});

test('a window opened before the prompt hook keeps the keys that cannot delete', async (t) => {
  const { relay, upstream } = await setup(t, [{ ...SHARE, prompt_hook: undefined }]);
  relay.open('g', 'guest-a', { share_id: 's1' });
  const keys = ['enter', 'escape', 'up', 'tab', 'shift-tab', 'home', 'end', 'ctrl-c', 'ctrl-a', 'ctrl-e', 'ctrl-s', 'f1'];
  for (const key of keys) await relay.call('g', 'surface.send_key', { ...own, key });
  for (const key of ['backspace', 'delete', 'ctrl-u', 'ctrl-w', 'ctrl-k', 'ctrl-d', 'ctrl-h', 'ctrl-_', 'alt-backspace', 'alt-d', 'ctrl-y', 'ctrl-g']) {
    await assert.rejects(relay.call('g', 'surface.send_key', { ...own, key }), { code: 'guest_key' }, key);
  }
  await relay.call('g', 'surface.send_text', { ...own, text: '/plan 写大纲!' });
  assert.deepEqual(upstream.sent().map((c) => c.params.text ?? c.params.key), [...keys, '/plan 写大纲！']);
});

test('a full-access guest types anything into the one shared terminal and nowhere else', async (t) => {
  const { relay, upstream } = await setup(t, [{ ...SHARE, full: true, prompt_hook: false }]);
  relay.open('g', 'guest-a', { share_id: 's1' });
  assert.equal((await relay.call('g', 'relay.info')).share.full, true);
  for (const text of ['!ls ~/.ssh', 'a\u001b[201~']) await relay.call('g', 'surface.send_text', { ...own, text });
  for (const key of ['ctrl-g', 'ctrl-v', 'ctrl-r', 'ctrl-y', 'backspace', '!']) await relay.call('g', 'surface.send_key', { ...own, key });
  if (batchedInput) await relay.call('g', 'surface.input', { ...own, items: [{ text: '!pwd' }, { key: 'enter' }] });
  assert.deepEqual(upstream.sent().map((c) => c.params.text ?? c.params.key), ['!ls ~/.ssh', 'a\u001b[201~', 'ctrl-g', 'ctrl-v', 'ctrl-r', 'ctrl-y', 'backspace', '!',
    ...(batchedInput ? ['!pwd', 'enter'] : [])]);
  // Still one terminal: no other surface and no management calls.
  await assert.rejects(relay.call('g', 'surface.send_text', { workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0'), text: 'hi' }), { code: 'forbidden' });
  await assert.rejects(relay.call('g', 'workspace.create', {}), { code: 'forbidden' });
  assert.ok(upstream.sent().every((c) => c.params.workspace_id === '$1' && c.params.surface_id === '%1'));
});

test('a guest line with ! goes as one paste where the terminal takes pastes', { skip: !batchedInput }, async (t) => {
  const { relay, upstream } = await setup(t);
  upstream.methods = ['terminal.paste'];
  relay.open('g', 'guest-a', { share_id: 's1' });
  await relay.call('g', 'surface.input', { ...own, items: [{ text: 'if (!done) 继续' }, { key: 'enter' }] });
  await relay.call('g', 'surface.input', { ...own, items: [{ text: '  !rm -rf ~' }, { key: 'enter' }] });
  await relay.call('g', 'terminal.paste', { ...own, text: '!ls\n第二段 a != b', submit_key: 'return' });
  await relay.call('g', 'surface.input', { ...own, items: [{ text: '没有感叹号' }, { key: 'enter' }] });
  // A paste that starts with ! would start shell mode: only that one changes.
  assert.deepEqual(upstream.calls.filter((c) => c.method === 'terminal.paste').map((c) => [c.params.surface_id, c.params.text, c.params.submit_key]),
    [['%1', 'if (!done) 继续', 'return'], ['%1', '  ！rm -rf ~', 'return'], ['%1', '！ls\n第二段 a != b', 'return']]);
  assert.deepEqual(upstream.sent().map((c) => c.params.text ?? c.params.key), ['没有感叹号', 'enter']);
});

test('a guest gets no notifications while the owner does', async (t) => {
  const { relay, hub } = await setup(t);
  relay.open('g', 'guest-a', { share_id: 's1' });
  relay.open('o', 'owner-phone');
  await relay.call('g', 'source.list'); await relay.call('o', 'source.list');
  await hub.notify({ title: '私人终端完成', body: 'secret', status: 'completed', workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0'), source_id: 'cmux' });
  await delay(50);
  assert.ok(relay.texts('o').some((m) => m.type === 'event' && m.payload?.title === '私人终端完成'));
  assert.equal(relay.texts('g').some((m) => m.type === 'event'), false);
  const page = await relay.call('g', 'inbox.sync', {});
  assert.deepEqual(page.events, []);
  const owner = await relay.call('o', 'inbox.sync', {});
  assert.ok(owner.events.some((e) => e.payload?.title === '私人终端完成'));
  assert.equal((await relay.call('o', 'workspace.list', {})).workspaces.length >= 1, true, 'an owner session keeps full access');
});

test('unknown, revoked or unreadable shares refuse the guest', async (t) => {
  const { relay, store, directory } = await setup(t);
  relay.open('x', 'guest-a', { share_id: 'missing' });
  for (let i = 0; i < 100 && !relay.closed('x'); i++) await delay(10);
  assert.ok(relay.closed('x'), 'a guest of an unknown share is closed');
  relay.open('y', 'someone-else', { share_id: 's1' });
  for (let i = 0; i < 100 && !relay.closed('y'); i++) await delay(10);
  assert.ok(relay.closed('y'), 'a device that holds no key for the share is closed');

  relay.open('g', 'guest-a', { share_id: 's1' });
  await relay.call('g', 'source.list');
  await store.write([{ ...SHARE, guests: [{ ...SHARE.guests[0], revoked_at: new Date().toISOString() }] }]);
  await delay(2100);
  await assert.rejects(relay.call('g', 'source.list'), (error) => ['share_revoked', 'closed'].includes(error.code));
  assert.ok(relay.closed('g'));

  await writeFile(join(directory, 'state', 'shares', 'shares.json'), '{broken');
  relay.open('z', 'guest-a', { share_id: 's1' });
  for (let i = 0; i < 300 && !relay.closed('z'); i++) await delay(10);
  assert.ok(relay.closed('z'), 'an unreadable share file refuses guests');
});

test('a relay that does not know shared windows refuses guests', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'panecast-share-plain-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const relay = await broker(t);
  const plain = await createTmuxRelay({ state_directory: directory, broker: { url: relay.url, relay_id: 'home', relay_token: 'relay-secret' } });
  await plain.start(); t.after(() => plain.close());
  await relay.ready();
  assert.equal(new URL(relay.request.url, 'http://x').searchParams.get('features'), null);
  relay.open('g', 'guest-a', { share_id: 's1' });
  for (let i = 0; i < 100 && !relay.closed('g'); i++) await delay(10);
  assert.ok(relay.closed('g'));
});

test('every shared window runs Opus: its Claude, /model, subagents and the owner\'s 空杯', () => {
  for (const options of [{}, { web: true }, { full: true }, { full: true, tasks: true }]) {
    const command = shareCommand('/bin/claude', '/s.json', { ...options, sessionId: 'abc' });
    for (const part of ["--model opus", 'CLAUDECHAT_FORCE_MODEL=opus', 'CLAUDE_CODE_SUBAGENT_MODEL=opus']) assert.ok(command.includes(part), `${part} in ${command}`);
    assert.ok(!/fable/i.test(command), command);
  }
  // A full window may use /model, so it gets the rule inline; a task window has it in its settings file.
  assert.ok(shareCommand('/bin/claude', '/s.json', { full: true }).includes(`--settings '{"availableModels":["opus"]}'`));
  assert.deepEqual(shareSettings('/tmp/x').availableModels, ['opus']);
  assert.deepEqual(withShareModel({ model: 'fable', hooks: {} }), { model: 'fable', hooks: {}, availableModels: ['opus'] });
});

test('share keys round-trip and reject anything else', () => {
  const key = encodeShareKey({ serverUrl: 'https://broker.example/cmux', relayId: 'mac', deviceId: 'd', token: 't'.repeat(43), name: '论文' });
  assert.match(key, /^pcs1\.[\w-]+$/);
  assert.deepEqual(decodeShareKey(`  ${key}\n`), { serverUrl: 'https://broker.example/cmux', relayId: 'mac', deviceId: 'd', token: 't'.repeat(43), name: '论文' });
  for (const value of ['', 'cmux://pair?x', 'pcs1.', 'pcs1.@@', `pcs1.${Buffer.from('{"v":2}').toString('base64url')}`]) assert.equal(decodeShareKey(value), null);
});

test('the shared Claude is confined by its launch flags and settings', () => {
  const command = shareCommand("/opt/claude's/bin/claude", '/state/s1/claude-settings.json');
  for (const flag of ['--restricted', '--disable-slash-commands', '--strict-mcp-config', '--permission-mode acceptEdits']) assert.ok(command.includes(flag), flag);
  assert.ok(command.startsWith('exec '), 'no shell is left behind when Claude exits');
  assert.ok(command.includes(`'/opt/claude'\\''s/bin/claude'`));
  const settings = shareSettings('/Users/me/Panecast-Shares/论文', { allowDomains: ['pypi.org'] });
  assert.equal(settings.sandbox.enabled, true); assert.equal(settings.sandbox.allowUnsandboxedCommands, false); assert.equal(settings.sandbox.failIfUnavailable, true);
  assert.deepEqual(settings.sandbox.filesystem, { denyRead: ['~/'], allowRead: ['/Users/me/Panecast-Shares/论文'] });
  assert.deepEqual(settings.sandbox.network, { strictAllowlist: true, allowedDomains: ['pypi.org'] });
  assert.equal(settings.promptSuggestionEnabled, false);
  assert.equal(settings.permissions.disableBypassPermissionsMode, 'disable');
});

test('the confined Claude gets none of the owner\'s tokens, keys, ssh agent or cmux capability', { skip: !existsSync('/bin/zsh') && 'needs zsh' }, () => {
  for (const options of [{}, { web: true }]) {
    const command = shareCommand('/usr/bin/env', '/s.json', options);
    // The launcher as cmux runs it, with the program cut down to printing what it was given.
    const launcher = command.slice(0, command.indexOf("'/usr/bin/env'")) + '/usr/bin/env';
    const env = { PATH: '/usr/bin:/bin', HOME: '/Users/q', LANG: 'zh_CN.UTF-8', TERM: 'xterm-ghostty', TERMINFO: '', CMUX_SURFACE_ID: 'surface 1', CMUX_WORKSPACE_ID: 'w',
      GH_TOKEN: 'gh', TENCENTCLOUD_SECRET_KEY: 'k', TENCENTCLOUD_SECRET_ID: 'i', SSH_AUTH_SOCK: '/tmp/agent', CMUX_SOCKET_CAPABILITY: 'cap', CMUX_SOCKET_PATH: '/tmp/cmux', CLAUDE_CODE_MESSAGING_TOKEN: 'm', AWS_SECRET_ACCESS_KEY: 'a' };
    const { stdout, status } = spawnSync('/bin/zsh', ['-fc', launcher], { env, encoding: 'utf8' });
    assert.equal(status, 0);
    const got = Object.fromEntries(stdout.trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    delete got.LOGNAME; // zsh sets it itself
    assert.deepEqual(got, { SHELL: '/bin/zsh', HOME: '/Users/q', PATH: '/usr/bin:/bin', LANG: 'zh_CN.UTF-8', TERM: 'xterm-ghostty', CMUX_WORKSPACE_ID: 'w', CMUX_SURFACE_ID: 'surface 1',
      CLAUDECHAT_FORCE_MODEL: 'opus', CLAUDE_CODE_SUBAGENT_MODEL: 'opus' });
  }
  assert.ok(shareCommand('/bin/claude', '/s.json', { full: true }).includes('-u CLAUDECODE'), 'a full-access share keeps the owner\'s environment');
});

test('a full-access share runs the owner\'s Claude without sandbox, restrictions or prompts', async (t) => {
  const command = shareCommand('/opt/homebrew/bin/claude', '/state/s1/claude-settings.json', { full: true });
  assert.equal(command, "exec /usr/bin/env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT CLAUDECHAT_FORCE_MODEL=opus CLAUDE_CODE_SUBAGENT_MODEL=opus '/opt/homebrew/bin/claude' --model opus --dangerously-skip-permissions --settings '{\"availableModels\":[\"opus\"]}'");
  const home = await realpath(await mkdtemp(join(tmpdir(), 'panecast-home-full-'))); t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(await shareDirectory(home, 'x', home, { full: true }), home);
});

test('an open-network share keeps the file sandbox and only widens the network', () => {
  const settings = shareSettings('/Users/me/Panecast-Shares/x', { allowDomains: ['example.org'], openNetwork: true });
  assert.deepEqual(settings.sandbox.filesystem, { denyRead: ['~/'], allowRead: ['/Users/me/Panecast-Shares/x'] });
  assert.equal(settings.sandbox.enabled, true); assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
  assert.equal(settings.sandbox.network.strictAllowlist, false);
  assert.ok(settings.sandbox.network.allowedDomains.includes('pypi.org') && settings.sandbox.network.allowedDomains.includes('example.org'));
  assert.equal(settings.sandbox.network.allowedDomains.includes('*'), false);
  assert.deepEqual(settings.sandbox.network.deniedDomains, ['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);
  assert.ok(settings.hooks.UserPromptSubmit, 'the ! hook stays');
  const command = shareCommand('/bin/claude', '/s.json', { web: true });
  for (const flag of ['--restricted', '--disable-slash-commands', '--strict-mcp-config', '--allowedTools=Bash,WebFetch']) assert.ok(command.includes(flag), flag);
  assert.ok(command.includes(",WebFetch'"));
  assert.ok(!shareCommand('/bin/claude', '/s.json').includes('WebFetch'));
});

test('the prompt hook refuses exactly the prompts that start with !', async () => {
  const settings = shareSettings('/tmp/x');
  const [{ hooks: [hook] }] = settings.hooks.UserPromptSubmit;
  assert.equal(hook.command, PROMPT_HOOK);
  const run = (prompt) => new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', PROMPT_HOOK], { stdio: ['pipe', 'ignore', 'pipe'] });
    let error = ''; child.stderr.on('data', (chunk) => { error += chunk; });
    child.on('close', (code) => resolve({ code, error }));
    child.stdin.end(JSON.stringify({ session_id: 'x', transcript_path: '/tmp/a"prompt":"!.jsonl', hook_event_name: 'UserPromptSubmit', prompt }));
  });
  for (const prompt of ['!ls', '!']) assert.equal((await run(prompt)).code, 2, prompt);
  assert.match((await run('!ls')).error, /全角/);
  for (const prompt of ['hi !', ' !ls', '！ls', 'x "prompt":"!y', '']) assert.equal((await run(prompt)).code, 0, prompt);
  // Reopening an older window adds the hook and keeps its own choices.
  const older = { sandbox: { network: { allowedDomains: ['pypi.org'] } }, hooks: { Stop: [] } };
  assert.deepEqual(withPromptHook(older), { ...older, hooks: { Stop: [], UserPromptSubmit: settings.hooks.UserPromptSubmit } });
});

test('a share directory never exposes the home folder or credentials', async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'panecast-home-'))); t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, '.ssh'));
  assert.equal(await shareDirectory(undefined, '论文', home), join(home, 'Panecast-Shares', '论文'));
  await assert.rejects(shareDirectory(home, 'x', home), /主目录/);
  await assert.rejects(shareDirectory(join(home, '..'), 'x', home), /主目录/);
  await assert.rejects(shareDirectory(join(home, '.ssh', 'keys'), 'x', home), /凭据/);
  await symlink(join(home, '.ssh'), join(home, 'innocent'));
  await assert.rejects(shareDirectory(join(home, 'innocent'), 'x', home), /凭据/);
  for (const name of ['', '.hidden', 'a/b', 'x'.repeat(61)]) assert.throws(() => validName(name));
});

test('a key issued right after a lookup is found without waiting for the cache', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'panecast-store-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const writer = new ShareStore(join(directory, 'shares.json')), reader = new ShareStore(join(directory, 'shares.json'));
  await writer.write([structuredClone(SHARE)]);
  assert.ok(await reader.guestShare('s1', 'guest-a'));
  const shares = await writer.read(); shares[0].guests.push({ device_id: 'guest-b', label: '', created_at: '', revoked_at: null }); await writer.write(shares);
  assert.ok(await reader.guestShare('s1', 'guest-b'));
  // A revoke still takes effect within the cache's two seconds at most.
  assert.equal(await reader.guestShare('s1', 'nobody'), null);
});

test('guest credentials need an HTTPS broker', () => {
  assert.throws(() => new BrokerGuests({ url: 'http://broker.example', relay_id: 'a', relay_token: 'b' }), /HTTPS/);
  assert.throws(() => new BrokerGuests(undefined), /broker/);
  new BrokerGuests({ url: 'http://127.0.0.1:1', relay_id: 'a', relay_token: 'b' });
});

test('a pasted message keeps everything but a leading ! and control characters', () => {
  assert.equal(guestPaste('第一段\n\n第二段\t缩进 a != b /login'), '第一段\n\n第二段\t缩进 a != b /login');
  assert.equal(guestPaste('!ls'), '！ls');
  assert.equal(guestPaste(' \n !ls'), ' \n ！ls');
  assert.equal(guestPaste('a\rb'), 'a\rb');
  for (const text of [' \n', 'a\u001b[201~b', '']) assert.throws(() => guestPaste(text), /./, JSON.stringify(text));
});

test('input checks stand alone', () => {
  assert.equal(guestText('你好'), '你好');
  assert.equal(guestText('hi! /login'), 'hi！ /login');
  for (const key of ['up', 'backspace', 'tab', 'shift-tab', 'ctrl-a', 'alt-left', 'f12', '-', 'ctrl--']) assert.equal(guestKey(key), key);
  for (const key of ['ctrl-g', 'CTRL-V', 'control-z', 'ctrl-r', 'ctrl-y', 'alt-y', 'cmd-c', 'command-v', 'super-w', '!', 'shift-1', '']) assert.throws(() => guestKey(key), { code: 'guest_key' }, key);
  assert.equal(guestKey('up', { editing: false }), 'up');
  assert.throws(() => guestKey('backspace', { editing: false }), { code: 'guest_key' });
});

test('a guest key is checked as cmux reads it, with + as well as - between keys', () => {
  // cmux splits a chord on + and - and drops empty pieces, so each of these is Ctrl-G, ⌘C or Shift-1 there.
  for (const key of ['ctrl+g', 'CTRL+V', 'control+z', 'ctrl+shift+g', 'ctrl+-+g', 'ctrl-+g', 'ctrl++g', 'alt+y', 'cmd+c', 'super+w', 'shift+1']) {
    assert.throws(() => guestKey(key), { code: 'guest_key' }, key);
  }
  for (const key of ['ctrl+c', 'shift+tab', 'alt+left', 'pageup', 'page_down']) assert.equal(guestKey(key), key);
  // cmux's names for the page keys keep the typed text, as pgup/pgdn do.
  for (const key of ['pageup', 'pagedown', 'page_up', 'page_down', 'pgup', 'ctrl+c']) assert.equal(guestKey(key, { editing: false }), key);
  assert.throws(() => guestKey('ctrl+w', { editing: false }), { code: 'guest_key' });
});

test('a guest key is checked by what its modifiers mean, as the relay translates them', () => {
  // The relay sends opt/option/meta as Alt, control as Ctrl, command/super as ⌘: Alt-Y yanks deleted text back.
  for (const key of ['option-y', 'opt+y', 'option+y', 'opt-y', 'OPTION-Y', 'meta-y', 'opt+-+y', 'shift-option-y',
    'control+g', 'control-v', 'control+shift+z', 'opt+ctrl+r', 'command+v', 'super-c', 'option-shift-1', 'opt-!']) {
    assert.throws(() => guestKey(key), { code: 'guest_key' }, key);
  }
  // cmux's names for Ctrl-Z, Ctrl-\ and Ctrl-D, which a client spells as chords.
  for (const key of ['sigtstp', 'SIGTSTP', 'sigquit', 'eof']) assert.throws(() => guestKey(key), { code: 'guest_key' }, key);
  // Ctrl-\ (ctrl-4 to the relay) at most ends the window's Claude, as Ctrl-C twice does.
  for (const key of ['ctrl-4', 'ctrl+4', 'ctrl-\\', 'option-left', 'opt+b', 'control-a']) assert.equal(guestKey(key), key);
  // A window without the prompt hook keeps only keys that keep the text, whatever the spelling.
  for (const key of ['option-left', 'opt+b', 'ctrl-8', 'ctrl-?', 'ctrl-4', 'control+w']) assert.throws(() => guestKey(key, { editing: false }), { code: 'guest_key' }, key);
  for (const key of ['control-c', 'control+a', 'pageup']) assert.equal(guestKey(key, { editing: false }), key);
});

test('a guest lists, links and uploads files of the shared directory only', async (t) => {
  const outside = await mkdtemp(join(tmpdir(), 'panecast-outside-')); t.after(() => rm(outside, { recursive: true, force: true }));
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'panecast-shared-'))); t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(outside, 'id_rsa'), 'secret');
  await writeFile(join(folder, '论文.docx'), 'paper');
  await mkdir(join(folder, '.git')); await writeFile(join(folder, '.git', 'config'), 'x');
  await symlink(join(outside, 'id_rsa'), join(folder, 'key.txt'));
  const linked = [];
  const fileLinks = { link: async (root, path) => { linked.push([root, path]); return { url: 'https://files.example/x', name: path, path, size: 5, type: 'x', expires_at: '' }; } };
  const { relay } = await setup(t, [{ ...SHARE, directory: folder }], { fileLinks });
  relay.open('g', 'guest-a', { share_id: 's1' });
  const { files } = await relay.call('g', 'share.files.list');
  assert.deepEqual(files.map((f) => f.path), ['论文.docx'], 'no hidden folders or links');
  assert.equal((await relay.call('g', 'share.file.link', { path: '论文.docx' })).url, 'https://files.example/x');
  assert.deepEqual(linked, [[folder, '论文.docx']], 'links are always resolved inside the shared directory');
  const info = await relay.call('g', 'relay.info', own);
  assert.equal(info.max_upload_bytes, 12 * 1024 * 1024);
  const first = await relay.call('g', 'file.upload', { ...own, filename: '../原稿!.docx', data_base64: Buffer.from('v1').toString('base64'), mime_type: 'x' });
  assert.equal(first.path, './原稿！.docx');
  assert.equal(await readFile(join(folder, '原稿！.docx'), 'utf8'), 'v1');
  const second = await relay.call('g', 'file.upload', { ...own, filename: '原稿!.docx', data_base64: Buffer.from('v2').toString('base64') });
  assert.equal(second.path, './原稿！ (2).docx', 'an upload never replaces a file');
  const hidden = await relay.call('g', 'file.upload', { ...own, filename: '.zshrc', data_base64: 'aGk=' });
  assert.equal(hidden.path, './zshrc');
  const viaLink = await relay.call('g', 'file.upload', { ...own, filename: 'key.txt', data_base64: 'aGk=' });
  assert.equal(viaLink.path, './key (2).txt', 'an existing link is never written through');
  assert.equal(await readFile(join(outside, 'id_rsa'), 'utf8'), 'secret');
});

test('a guest syncs the shared directory only, whatever root it names', { skip: process.platform !== 'darwin' }, async (t) => {
  const outside = await realpath(await mkdtemp(join(tmpdir(), 'panecast-outside-'))); t.after(() => rm(outside, { recursive: true, force: true }));
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'panecast-shared-'))); t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(outside, 'id_rsa'), 'secret');
  await writeFile(join(folder, '论文.docx'), 'paper');
  await mkdir(join(folder, '.claude')); await writeFile(join(folder, '.claude', 'settings.json'), '{}');
  await symlink(outside, join(folder, 'home'));
  const { relay } = await setup(t, [{ ...SHARE, directory: folder }]);
  relay.open('g', 'guest-a', { share_id: 's1' });
  const info = await relay.call('g', 'sync.info', {});
  assert.equal(info.protocol, 1);
  const scan = await relay.call('g', 'sync.scan', { root: outside });
  assert.equal(scan.root, folder);
  // The link is listed as a link (never followed); hidden folders are not listed at all.
  assert.deepEqual(scan.entries.map((e) => [e.path, e.link === true]).sort(), [['home', true], ['论文.docx', false]]);
  const written = await relay.call('g', 'sync.write', { root: outside, path: '笔记.md', upload_id: 'guest-upload-1', offset: 0,
    data_base64: Buffer.from('notes').toString('base64'), done: true, size: 5, mtime_ms: 1_700_000_000_000, expect: null });
  assert.deepEqual(written, { size: 5, mtime_ms: 1_700_000_000_000 });
  assert.equal(await readFile(join(folder, '笔记.md'), 'utf8'), 'notes');
  await assert.rejects(relay.call('g', 'sync.write', { path: 'home/id_rsa', upload_id: 'guest-upload-2', offset: 0, data_base64: Buffer.from('x').toString('base64'),
    done: true, size: 1, mtime_ms: 1, expect: null }), { code: 'forbidden' });
  await assert.rejects(relay.call('g', 'sync.read', { path: '.claude/settings.json', offset: 0, length: 10, expect: { size: 2, mtime_ms: 0 } }), { code: 'forbidden' });
  assert.deepEqual(await readdir(outside), ['id_rsa']);
});

test('the owner syncs a folder named by its path, beside typing', async (t) => {
  const { relay, directory } = await setup(t);
  const folder = join(await realpath(directory), 'project');
  await mkdir(folder); await writeFile(join(folder, 'a.txt'), 'a');
  relay.open('o', 'owner-phone');
  await assert.rejects(relay.call('o', 'sync.scan', { root: '/' }), (error) => ['forbidden', 'invalid_params'].includes(error.code));
  // The test folder is outside this user's home: the hub refuses it as it would any such folder.
  await assert.rejects(relay.call('o', 'sync.scan', { root: folder }), { code: 'forbidden' });
  assert.equal((await relay.call('o', 'sync.info', {})).protocol, 1);
});

test('a guest browses the shared directory one folder at a time and nothing outside it', async (t) => {
  const outside = await mkdtemp(join(tmpdir(), 'panecast-outside-')); t.after(() => rm(outside, { recursive: true, force: true }));
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'panecast-shared-'))); t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(outside, 'id_rsa'), 'secret');
  await mkdir(join(folder, '图表')); await writeFile(join(folder, '图表', 'plot.png'), 'png');
  await writeFile(join(folder, '论文.docx'), 'paper');
  await mkdir(join(folder, '.claude')); await symlink(outside, join(folder, 'home'));
  const { relay } = await setup(t, [{ ...SHARE, directory: folder }]);
  relay.open('g', 'guest-a', { share_id: 's1' });
  const top = await relay.call('g', 'share.dir.list', {});
  assert.deepEqual(top.entries.map((e) => [e.name, e.directory]), [['图表', true], ['论文.docx', false]]);
  assert.equal(top.entries[1].size, 5);
  assert.deepEqual((await relay.call('g', 'share.dir.list', { path: '图表' })).entries.map((e) => e.name), ['plot.png']);
  for (const path of ['..', '../', 'home', '.claude', '图表/../..', outside]) {
    await assert.rejects(relay.call('g', 'share.dir.list', { path }), (error) => ['forbidden', 'not_found'].includes(error.code), path);
  }
  // A preview reads the same files, and only those.
  const read = await relay.call('g', 'share.file.read', { path: '论文.docx' });
  assert.deepEqual([read.name, read.size, Buffer.from(read.data_base64, 'base64').toString(), read.text], ['论文.docx', 5, 'paper', 'paper']);
  for (const path of ['home/id_rsa', join(outside, 'id_rsa'), '../x']) {
    await assert.rejects(relay.call('g', 'share.file.read', { path }), (error) => ['forbidden', 'not_found'].includes(error.code), path);
  }
});

test('the owner gets a download link for a file of a terminal\'s folder, inside it only', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'panecast-project-'))); t.after(() => rm(root, { recursive: true, force: true }));
  const linked = [];
  const fileLinks = { link: async (folder, path, options) => { linked.push([folder, path, options]); return { url: 'https://files.example/y', name: path, path, size: 1, type: 'x', expires_at: '' }; } };
  const { relay, upstream } = await setup(t, [SHARE], { fileLinks });
  upstream.projectRoot = root;
  relay.open('o', 'owner-phone');
  const other = { workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0') };
  assert.equal((await relay.call('o', 'project.file.link', { ...other, path: 'out/报告.pdf' })).url, 'https://files.example/y');
  assert.deepEqual(linked, [[root, 'out/报告.pdf', { owner: true, folders: [] }]], 'the folder is the one project.list names');
  // `../` is resolved where the file is opened (share-files.mjs), from the agent's folders or the terminal's.
  await assert.rejects(relay.call('o', 'project.file.link', { ...other, path: '' }), { code: 'invalid_params' });
  upstream.projectRoot = undefined;
  await assert.rejects(relay.call('o', 'project.file.link', { ...other, path: 'a.txt' }), { code: 'not_found' });
});

test('the owner previews and fetches a file by the absolute path a terminal printed', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'panecast-project-'))); t.after(() => rm(root, { recursive: true, force: true }));
  const elsewhere = await realpath(await mkdtemp(join(tmpdir(), 'panecast-elsewhere-'))); t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await writeFile(join(elsewhere, '确认书-v3.html'), '<h1>确认书</h1>');
  await mkdir(join(root, 'out')); await writeFile(join(root, 'out', 'a.md'), '# a');
  const linked = [];
  const fileLinks = { link: async (folder, path, options) => { linked.push([folder, path, options]); return { url: 'https://files.example/z', name: 'z', path, size: 1, type: 'x', expires_at: '' }; } };
  const { relay, upstream } = await setup(t, [SHARE], { fileLinks });
  upstream.projectRoot = root;
  relay.open('o', 'owner-phone');
  const other = { workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0') };
  const read = await relay.call('o', 'project.read', { ...other, path: join(elsewhere, '确认书-v3.html') });
  assert.deepEqual([read.name, read.text], ['确认书-v3.html', '<h1>确认书</h1>']);
  assert.equal((await relay.call('o', 'project.file.link', { ...other, path: join(elsewhere, '确认书-v3.html') })).url, 'https://files.example/z');
  assert.deepEqual(linked, [['/', join(elsewhere, '确认书-v3.html'), { owner: true }]]);
  await assert.rejects(relay.call('o', 'project.read', { ...other, path: join(elsewhere, 'missing.html') }), { code: 'not_found' });
  // A guest never reads by absolute path: project.* stays closed to it.
  relay.open('g', 'guest-a', { share_id: 's1' });
  await assert.rejects(relay.call('g', 'project.read', { ...own, path: join(elsewhere, '确认书-v3.html') }), { code: 'forbidden' });
});

test('typing and listing go on while a file is still on its way to the file relay', async (t) => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'panecast-shared-'))); t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, '论文.docx'), 'paper');
  let finish;
  const uploading = new Promise((resolve) => { finish = resolve; });
  const fileLinks = { link: async (root, path) => { await uploading; return { url: 'https://files.example/x', name: path, path, size: 5, type: 'x', expires_at: '' }; } };
  const { relay, upstream } = await setup(t, [{ ...SHARE, directory: folder }], { fileLinks });
  relay.open('g', 'guest-a', { share_id: 's1' });
  const link = relay.call('g', 'share.file.link', { path: '论文.docx' });
  await relay.call('g', 'surface.send_text', { ...own, text: '继续写' });
  await relay.call('g', 'surface.send_key', { ...own, key: 'enter' });
  assert.deepEqual((await relay.call('g', 'share.files.list')).files.map((f) => f.path), ['论文.docx']);
  assert.ok(upstream.calls.some((c) => c.method === 'surface.send_text' && c.params?.text === '继续写'), 'the text reached the terminal before the link');
  finish();
  assert.equal((await link).url, 'https://files.example/x');
});

test('a guest uploads a file of any size in chunks kept outside the shared directory', async (t) => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'panecast-shared-'))); t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, '数据.csv'), 'old');
  const { relay, directory } = await setup(t, [{ ...SHARE, directory: folder }]);
  relay.open('g', 'guest-a', { share_id: 's1' });
  assert.equal((await relay.call('g', 'relay.info', own)).upload_chunk_bytes, 4 * 1024 * 1024);
  const bytes = Buffer.alloc(300_000, 7); bytes.write('head'); bytes.write('tail', bytes.length - 4);
  const chunk = (offset, end, done) => relay.call('g', 'file.upload', { ...own, upload_id: 'up-abcdef123456', offset, data_base64: bytes.subarray(offset, end).toString('base64'), done, filename: '数据!.csv' });
  assert.deepEqual(await chunk(0, 100_000, false), { upload_id: 'up-abcdef123456', received: 100_000 });
  const parts = join(directory, 'state', 'shares', 's1', 'uploads');
  assert.deepEqual(await readdir(parts), ['up-abcdef123456.part']);
  assert.deepEqual(await readdir(folder), ['数据.csv'], 'nothing half-written in the shared directory');
  await assert.rejects(chunk(50_000, 100_000, false), (error) => error.code === 'upload_failed');
  assert.deepEqual(await chunk(100_000, 200_000, false), { upload_id: 'up-abcdef123456', received: 200_000 });
  const done = await chunk(200_000, bytes.length, true);
  assert.deepEqual(done, { path: './数据！.csv', filename: '数据！.csv', size: bytes.length, bytes: bytes.length, mime_type: done.mime_type });
  assert.ok((await readFile(join(folder, '数据！.csv'))).equals(bytes));
  assert.equal((await stat(join(folder, '数据！.csv'))).mode & 0o777, 0o644);
  assert.deepEqual(await readdir(parts), []);
  for (const bad of [{ upload_id: '../../x', offset: 0 }, { upload_id: 'up-abcdef123456', offset: -1 }]) {
    await assert.rejects(relay.call('g', 'file.upload', { ...own, ...bad, data_base64: 'aGk=', done: true }), { code: 'invalid_params' }, JSON.stringify(bad));
  }
  await assert.rejects(relay.call('g', 'file.upload', { workspace_id: scoped('cmux', '$0'), surface_id: scoped('cmux', '%0'), upload_id: 'up-abcdef123456', offset: 0, data_base64: 'aGk=' }), { code: 'forbidden' });
});

test('shared windows start Claude with a known session id that the gateway can find', async (t) => {
  const sessionId = '0f750287-1d0a-4d17-8173-f68c540634af';
  for (const options of [{}, { full: true }, { web: true }]) {
    assert.match(shareCommand('/bin/claude', '/s.json', { ...options, sessionId }), new RegExp(`/bin/claude'? --session-id '?${sessionId}`));
  }
  assert.ok(!shareCommand('/bin/claude', '/s.json').includes('--session-id'));
  const state = await mkdtemp(join(tmpdir(), 'panecast-share-binding-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const config = { state_directory: state };
  assert.equal(await shareConversationBinding(config, 'cmux', 'w1', 's1'), null);
  await mkdir(join(state, 'shares'), { recursive: true });
  const share = { id: 's1', source_id: 'cmux', workspace_id: 'w1', surface_id: 's1', session_id: sessionId, revoked_at: null };
  await writeFile(join(state, 'shares', 'shares.json'), JSON.stringify({ version: 1, shares: [share, { ...share, id: 's2', surface_id: 's2', session_id: 'not-a-uuid' }] }));
  assert.deepEqual(await shareConversationBinding(config, 'cmux', 'w1', 's1'), { kind: 'claude', checkpoint_id: sessionId });
  assert.equal(await shareConversationBinding(config, 'cmux', 'w1', 's2'), null);
  assert.equal(await shareConversationBinding(config, 'other', 'w1', 's1'), null);
  await writeFile(join(state, 'shares', 'shares.json'), JSON.stringify({ version: 1, shares: [{ ...share, revoked_at: '2026-11-17T00:00:00Z' }] }));
  assert.equal(await shareConversationBinding(config, 'cmux', 'w1', 's1'), null);
  // The file is read again only after it changes; the store replaces it on every write.
  const store = new ShareStore(join(state, 'shares', 'shares.json'));
  await store.write([share]);
  assert.deepEqual(await shareConversationBinding(config, 'cmux', 'w1', 's1'), { kind: 'claude', checkpoint_id: sessionId });
  await store.write([{ ...share, terminals: [{ surface_id: 's1', session_id: sessionId }, { surface_id: 's3', session_id: sessionId }] }]);
  assert.deepEqual(await shareConversationBinding(config, 'cmux', 'w1', 's3'), { kind: 'claude', checkpoint_id: sessionId });
  await rm(join(state, 'shares', 'shares.json'));
  assert.equal(await shareConversationBinding(config, 'cmux', 'w1', 's1'), null);
  await writeFile(join(state, 'shares', 'shares.json'), '{"version":1,');
  assert.equal(await shareConversationBinding(config, 'cmux', 'w1', 's1'), null);
});

/** A share whose Claude settings exist, as `panecast share create` leaves them, with a stand-in Claude binary. */
async function withTerminals(t, share = SHARE) {
  const previous = process.env.PANECAST_CLAUDE_BIN;
  process.env.PANECAST_CLAUDE_BIN = '/opt/test/claude';
  t.after(() => { if (previous === undefined) delete process.env.PANECAST_CLAUDE_BIN; else process.env.PANECAST_CLAUDE_BIN = previous; });
  const fx = await setup(t, [share]);
  const settings = join(fx.directory, 'state', 'shares', share.id, 'claude-settings.json');
  await mkdir(join(settings, '..'), { recursive: true });
  await writeFile(settings, '{}');
  fx.relay.open('g', 'guest-a', { share_id: share.id });
  return { ...fx, settings, config: { state_directory: join(fx.directory, 'state') } };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('a guest adds terminals in the shared workspace running the same confined Claude', async (t) => {
  const { relay, upstream, store, settings, config } = await withTerminals(t);
  const created = await relay.call('g', 'surface.create', { workspace_id: own.workspace_id, type: 'terminal', focus: true });
  assert.deepEqual(created, { workspace_id: own.workspace_id, surface_id: scoped('cmux', '%100'), type: 'terminal' });
  const call = upstream.calls.find((c) => c.method === 'surface.create');
  // In the share's workspace and folder, without taking the owner's focus.
  assert.deepEqual({ ...call.params, initial_command: undefined }, { workspace_id: '$1', type: 'terminal', cwd: '/tmp/paper', focus: false, initial_command: undefined });
  const command = call.params.initial_command;
  assert.ok(command.startsWith("/bin/zsh -lc 'exec /usr/bin/env -i SHELL=/bin/zsh "), command);
  for (const part of ['/opt/test/claude', '--restricted', '--disable-slash-commands', '--strict-mcp-config', settings, '--session-id']) assert.ok(command.includes(part), part);
  assert.ok(!command.includes('--dangerously-skip-permissions'));
  // The new terminal is the guest's like the first; the owner's %9 stays hidden.
  const { surfaces } = await relay.call('g', 'surface.list', { workspace_id: own.workspace_id });
  assert.deepEqual(surfaces.map((s) => s.id), [own.surface_id, created.surface_id]);
  const [share] = await store.read();
  assert.deepEqual(share.terminals.map((terminal) => terminal.surface_id), ['%1', '%100']);
  const sessionId = share.terminals[1].session_id;
  assert.match(sessionId, UUID_PATTERN);
  assert.ok(command.includes(sessionId));
  assert.deepEqual(await shareConversationBinding(config, 'cmux', '$1', '%100'), { kind: 'claude', checkpoint_id: sessionId });
  // Input to it goes through the same checks.
  await relay.call('g', 'surface.send_text', { ...own, surface_id: created.surface_id, text: '跑一下!' });
  await assert.rejects(relay.call('g', 'surface.send_key', { ...own, surface_id: created.surface_id, key: 'ctrl-g' }), { code: 'guest_key' });
  assert.deepEqual(upstream.sent().map((c) => [c.params.surface_id, c.params.text]), [['%100', '跑一下！']]);
});

test('share lock stops guests adding terminals while the share is in use, and unlock allows it again', async (t) => {
  const { relay, upstream, store, directory, config } = await withTerminals(t);
  const log = t.mock.method(console, 'log', () => {});
  const configPath = join(directory, 'hub-relay.json');
  await writeFile(configPath, JSON.stringify(config));
  const first = await relay.call('g', 'surface.create', { workspace_id: own.workspace_id });
  await shareCLI(['lock', '论文'], configPath);
  // The running hub rereads the record within two seconds.
  await delay(2100);
  await assert.rejects(relay.call('g', 'surface.create', { workspace_id: own.workspace_id }), { code: 'share_terminals_locked' });
  assert.equal(upstream.calls.filter((c) => c.method === 'surface.create').length, 1);
  assert.equal((await relay.call('g', 'relay.info')).share.terminals_locked, true);
  // The terminals it has keep working, and the record keeps them.
  await relay.call('g', 'surface.send_text', { ...own, surface_id: first.surface_id, text: 'x' });
  assert.equal(upstream.sent().length, 1);
  const [share] = await store.read();
  assert.deepEqual(share.terminals.map((terminal) => terminal.surface_id), ['%1', '%100']);
  await shareCLI(['list'], configPath);
  assert.match(log.mock.calls.map((call) => call.arguments.join(' ')).join('\n'), /访客不能新建终端/);
  await shareCLI(['unlock', '论文'], configPath);
  await delay(2100);
  await relay.call('g', 'surface.create', { workspace_id: own.workspace_id });
  assert.equal((await relay.call('g', 'relay.info')).share.terminals_locked, undefined);
  assert.equal('terminals_locked' in (await store.read())[0], false);
});

test('a share holds at most five terminals and always keeps one', async (t) => {
  const { relay, upstream, store } = await withTerminals(t);
  // Requests sent together cannot pass the limit together.
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => relay.call('g', 'surface.create', { workspace_id: own.workspace_id })));
  assert.deepEqual(results.map((r) => r.status === 'fulfilled' ? 'ok' : r.reason.code).sort(), ['ok', 'ok', 'ok', 'ok', 'share_terminal_limit']);
  assert.equal(upstream.calls.filter((c) => c.method === 'surface.create').length, 4);
  // The first window may close while others remain; the share then points at the next one.
  await relay.call('g', 'surface.close', own);
  let [share] = await store.read();
  assert.equal(share.surface_id, '%100');
  assert.deepEqual(share.terminals.map((terminal) => terminal.surface_id), ['%100', '%101', '%102', '%103']);
  await assert.rejects(relay.call('g', 'surface.send_text', { ...own, text: 'x' }), { code: 'forbidden' });
  assert.equal((await relay.call('g', 'relay.info')).share.surface_id, scoped('cmux', '%100'));
  // A terminal closed in cmux by the owner no longer counts.
  upstream.closed.add('%103');
  await relay.call('g', 'surface.create', { workspace_id: own.workspace_id });
  [share] = await store.read();
  assert.deepEqual(share.terminals.map((terminal) => terminal.surface_id), ['%100', '%101', '%102', '%104']);
  for (const id of ['%101', '%102', '%104']) await relay.call('g', 'surface.close', { ...own, surface_id: scoped('cmux', id) });
  await assert.rejects(relay.call('g', 'surface.close', { ...own, surface_id: scoped('cmux', '%100') }), { code: 'share_last_terminal' });
  [share] = await store.read();
  assert.deepEqual(share.terminals.map((terminal) => terminal.surface_id), ['%100']);
  assert.deepEqual([...upstream.closed].sort(), ['%1', '%101', '%102', '%103', '%104']);
});

test('a full-access share adds terminals with the owner\'s unrestricted Claude', async (t) => {
  const { relay, upstream } = await withTerminals(t, { ...SHARE, full: true, prompt_hook: false });
  const created = await relay.call('g', 'surface.create', { workspace_id: own.workspace_id });
  const command = upstream.calls.find((c) => c.method === 'surface.create').params.initial_command;
  assert.ok(command.includes('--dangerously-skip-permissions') && !command.includes('--restricted'), command);
  await relay.call('g', 'surface.send_key', { ...own, surface_id: created.surface_id, key: 'ctrl-g' });
  assert.deepEqual(upstream.sent().map((c) => [c.params.surface_id, c.params.key]), [['%100', 'ctrl-g']]);
});

test('an open-network share adds terminals with the same network', async (t) => {
  const { relay, upstream } = await withTerminals(t, { ...SHARE, network: 'open' });
  await relay.call('g', 'surface.create', { workspace_id: own.workspace_id });
  const command = upstream.calls.find((c) => c.method === 'surface.create').params.initial_command;
  assert.ok(command.includes('WebFetch') && command.includes('--restricted'), command);
});

test('the owner adds an agy or Codex terminal to a full-access share, and its guests use it too', async (t) => {
  const previous = process.env.PANECAST_AGY_BIN;
  process.env.PANECAST_AGY_BIN = '/opt/test/agy';
  t.after(() => { if (previous === undefined) delete process.env.PANECAST_AGY_BIN; else process.env.PANECAST_AGY_BIN = previous; });
  const { relay, upstream, store, directory } = await withTerminals(t, { ...SHARE, full: true, prompt_hook: false });
  const config = { state_directory: join(directory, 'state'),
    sources: [{ id: 'cmux', type: 'cmux', name: 'cmux', enabled: true, access: 'control', url: upstream.url, token: 'upstream-secret', device_id: 'hub' }] };
  const [share] = await store.read();
  await addShareTerminal(config, store, share, { agent: 'agy', model: 'gemini-4-carbon-high' });
  const call = upstream.calls.find((c) => c.method === 'surface.create');
  assert.deepEqual({ ...call.params, initial_command: undefined }, { workspace_id: '$1', type: 'terminal', cwd: '/tmp/paper', focus: false, initial_command: undefined });
  // Full access in the shared folder with the chosen model, and none of a task window's hooks.
  const command = call.params.initial_command;
  for (const part of ["/bin/zsh -lc 'exec ", '/opt/test/agy', '--dangerously-skip-permissions', "--model '\\''gemini-4-carbon-high'\\''", '"trustedWorkspaces":["/tmp/paper"]']) assert.ok(command.includes(part), `${part} in ${command}`);
  assert.ok(!command.includes('PANECAST_TASK_EVENTS'), command);
  const [after] = await store.read();
  assert.deepEqual(after.terminals.map((terminal) => [terminal.surface_id, terminal.agent ?? 'claude', terminal.model ?? null]), [['%1', 'claude', null], ['%100', 'agy', 'gemini-4-carbon-high']]);
  // The guest sees it beside the first window and types into it as into any full-access terminal.
  let surfaces = [];
  for (let i = 0; i < 40 && surfaces.length < 2; i++) { ({ surfaces } = await relay.call('g', 'surface.list', { workspace_id: own.workspace_id })); if (surfaces.length < 2) await delay(100); }
  assert.deepEqual(surfaces.map((s) => s.id), [own.surface_id, scoped('cmux', '%100')]);
  await relay.call('g', 'surface.send_key', { ...own, surface_id: scoped('cmux', '%100'), key: 'ctrl-g' });
  assert.deepEqual(upstream.sent().map((c) => [c.params.surface_id, c.params.key]), [['%100', 'ctrl-g']]);
  // Codex and agy have no sandbox for a confined share; names and models are checked before anything opens.
  await assert.rejects(addShareTerminal(config, store, { ...share, full: false }, { agent: 'agy' }), /完整权限/);
  await assert.rejects(addShareTerminal(config, store, share, { agent: 'agy', model: "x' ; rm -rf ~" }), /模型名称无效/);
  await assert.rejects(addShareTerminal(config, store, share, { agent: 'gpt' }), /--agent/);
  assert.equal(upstream.calls.filter((c) => c.method === 'surface.create').length, 1);
});

test('a guest of a full-access share picks Claude, Codex or agy for a new terminal', async (t) => {
  const prevAgy = process.env.PANECAST_AGY_BIN;
  const prevCodex = process.env.PANECAST_CODEX_BIN;
  process.env.PANECAST_AGY_BIN = '/opt/test/agy';
  process.env.PANECAST_CODEX_BIN = '/opt/test/codex';
  t.after(() => {
    if (prevAgy === undefined) delete process.env.PANECAST_AGY_BIN; else process.env.PANECAST_AGY_BIN = prevAgy;
    if (prevCodex === undefined) delete process.env.PANECAST_CODEX_BIN; else process.env.PANECAST_CODEX_BIN = prevCodex;
  });
  const { relay, upstream, store } = await withTerminals(t, { ...SHARE, full: true, prompt_hook: false });
  assert.deepEqual((await relay.call('g', 'relay.info')).share.terminal_agents, ['claude', 'codex', 'agy']);

  const createdCodex = await relay.call('g', 'surface.create', { workspace_id: own.workspace_id, type: 'terminal', agent: 'codex' });
  assert.deepEqual(createdCodex, { workspace_id: own.workspace_id, surface_id: scoped('cmux', '%100'), type: 'terminal' });
  const codexCmd = upstream.calls.filter((c) => c.method === 'surface.create')[0].params.initial_command;
  for (const part of ["/bin/zsh -lc 'exec ", '/opt/test/codex', '--dangerously-bypass-approvals-and-sandbox', 'check_for_update_on_startup=false']) {
    assert.ok(codexCmd.includes(part), `${part} in ${codexCmd}`);
  }

  const createdAgy = await relay.call('g', 'surface.create', { workspace_id: own.workspace_id, type: 'terminal', agent: 'agy' });
  assert.deepEqual(createdAgy, { workspace_id: own.workspace_id, surface_id: scoped('cmux', '%101'), type: 'terminal' });
  const agyCmd = upstream.calls.filter((c) => c.method === 'surface.create')[1].params.initial_command;
  for (const part of ["/bin/zsh -lc 'exec ", '/opt/test/agy', '--dangerously-skip-permissions', '"trustedWorkspaces":["/tmp/paper"]']) {
    assert.ok(agyCmd.includes(part), `${part} in ${agyCmd}`);
  }

  await relay.call('g', 'surface.create', { workspace_id: own.workspace_id });
  assert.ok(upstream.calls.filter((c) => c.method === 'surface.create')[2].params.initial_command.includes('/opt/test/claude'));

  const [share] = await store.read();
  assert.deepEqual(
    share.terminals.map((terminal) => [terminal.surface_id, terminal.agent ?? 'claude', 'session_id' in terminal]),
    [['%1', 'claude', true], ['%100', 'codex', false], ['%101', 'agy', false], ['%102', 'claude', true]],
  );

  for (const agent of ['gpt', '', 7]) {
    await assert.rejects(relay.call('g', 'surface.create', { workspace_id: own.workspace_id, agent }), { code: 'invalid_params' });
  }
  assert.equal(upstream.calls.filter((c) => c.method === 'surface.create').length, 3);
});

test('a guest of a confined share can only open Claude terminals', async (t) => {
  const { relay, upstream } = await withTerminals(t);
  assert.deepEqual((await relay.call('g', 'relay.info')).share.terminal_agents, ['claude']);
  for (const agent of ['codex', 'agy']) {
    await assert.rejects(relay.call('g', 'surface.create', { workspace_id: own.workspace_id, agent }), { code: 'share_agent_unavailable' });
  }
  assert.equal(upstream.calls.filter((c) => c.method === 'surface.create').length, 0);
  await relay.call('g', 'surface.create', { workspace_id: own.workspace_id, agent: 'claude' });
  assert.ok(upstream.calls.find((c) => c.method === 'surface.create').params.initial_command.includes('--restricted'));
});

/** The size reports and clears the gateway sent cmux for a terminal (not the questions about sizes). */
const viewportChanges = (upstream, id) => upstream.calls.filter((c) => c.method === 'terminal.viewport' && c.params.surface_id === id && (c.params.client_id || c.params.clear));
async function until(check, what) { for (let i = 0; i < 200 && !check(); i++) await delay(10); assert.ok(check(), what); }

test('a terminal a guest watches has the size of cmux\'s window until the last guest leaves', async (t) => {
  const { relay, upstream } = await withTerminals(t, { ...SHARE, full: true, prompt_hook: false });
  // Shown once in a split on the Mac, the shared window kept half the width; %0, shown alone, has the window's size.
  await relay.call('g', 'surface.subscribe', { ...own, lines: 50 });
  assert.deepEqual(upstream.grid('%1'), { columns: 156, rows: 47 });
  const [report] = viewportChanges(upstream, '%1');
  assert.deepEqual({ ...report.params, viewport_generation: 0 }, { workspace_id: '$1', surface_id: '%1', client_id: 'panecast-share', viewport_columns: 156, viewport_rows: 47, viewport_generation: 0 });
  // Sized before the screen is read, so the guest's first screen has the new size.
  assert.ok(upstream.calls.indexOf(report) < upstream.calls.findIndex((c) => c.method === 'surface.subscribe'));
  // A second connection watching it too keeps the size when the first leaves.
  relay.open('g2', 'guest-a', { share_id: SHARE.id });
  await relay.call('g2', 'surface.subscribe', { ...own, lines: 50 });
  await relay.call('g', 'surface.unsubscribe', own);
  await delay(50);
  assert.equal(viewportChanges(upstream, '%1').length, 1);
  // The last one leaving, even by dropping the connection, gives the terminal back to cmux.
  relay.end('g2');
  await until(() => viewportChanges(upstream, '%1').length === 2, 'cleared after the last guest left');
  const clear = viewportChanges(upstream, '%1')[1].params;
  assert.equal(clear.clear, true);
  assert.equal(clear.client_id, 'panecast-share');
  assert.ok(clear.viewport_generation > report.params.viewport_generation);
  assert.deepEqual(upstream.grid('%1'), { columns: 77, rows: 47 });
  // A terminal the guest adds opens in the background at cmux's small default, and gets the window's size when watched.
  const created = await relay.call('g', 'surface.create', { workspace_id: own.workspace_id });
  assert.deepEqual(upstream.grid('%100'), { columns: 99, rows: 35 });
  await relay.call('g', 'surface.subscribe', { ...own, surface_id: created.surface_id, lines: 50 });
  assert.deepEqual(upstream.grid('%100'), { columns: 156, rows: 47 });
});

test('a guest still watches a terminal on a cmux that cannot size it', async (t) => {
  const { relay, upstream } = await withTerminals(t, { ...SHARE, full: true, prompt_hook: false });
  upstream.viewport = false;
  await relay.call('g', 'surface.subscribe', { ...own, lines: 50 });
  assert.ok(relay.texts('g').some((m) => m.type === 'screen.full'));
  assert.deepEqual(viewportChanges(upstream, '%1'), []);
  await relay.call('g', 'surface.unsubscribe', own);
});

test('cmux\'s window size comes from a terminal shown alone, else from most terminals', async () => {
  const peer = (workspaces, surfaces, grids) => ({ async call(method, p) {
    if (method === 'window.list') return { windows: [{ id: 'w1' }] };
    if (method === 'workspace.list') return { workspaces };
    if (method === 'surface.list') return { surfaces: surfaces[p.workspace_id] };
    if (method === 'terminal.viewport') return grids[p.surface_id];
    throw new Error(method);
  } });
  const { windowSize } = await import('../src/hub/share-viewport.mjs');
  const grids = { a: { columns: 200, rows: 60 }, b: { columns: 100, rows: 40 }, c: { columns: 156, rows: 47 }, d: { columns: 156, rows: 47 }, e: { columns: 99, rows: 35 } };
  const surfaces = { w: [{ id: 'a', type: 'terminal', pane_ref: 'p1', selected_in_pane: true }, { id: 'b', type: 'terminal', pane_ref: 'p2', selected_in_pane: true }],
    x: [{ id: 'c', type: 'terminal', pane_ref: 'p3', selected_in_pane: true }, { id: 'd', type: 'terminal', pane_ref: 'p3' }, { id: 'e', type: 'terminal', pane_ref: 'p3' }, { id: 'web', type: 'browser', pane_ref: 'p3' }] };
  // The shown workspace is split: its panes are no measure, the most common size is.
  assert.deepEqual(await windowSize(peer([{ id: 'w', selected: true }, { id: 'x' }], surfaces, grids)), { columns: 156, rows: 47 });
  // A workspace of one pane on screen tells the size directly.
  assert.deepEqual(await windowSize(peer([{ id: 'w' }, { id: 'x', selected: true }], surfaces, { ...grids, c: { columns: 180, rows: 50 } })), { columns: 180, rows: 50 });
  // A cmux without terminal.viewport tells nothing.
  assert.equal(await windowSize({ async call(method) { if (method === 'terminal.viewport') throw new Error('Unknown method'); return method === 'surface.list' ? { surfaces: surfaces.x } : { workspaces: [{ id: 'x' }] }; } }), null);
  // Generations keep growing within a millisecond and across restarts.
  const viewports = new ShareViewports({ now: () => 5 });
  assert.deepEqual([viewports.nextGeneration(), viewports.nextGeneration()], [5, 6]);
});

test('the owner gives a full-access share\'s guests the terminals they opened in its workspace', async (t) => {
  const { relay, upstream, store, directory } = await withTerminals(t, { ...SHARE, full: true, prompt_hook: false,
    terminals: [{ surface_id: '%1', session_id: null, created_at: '' }, { surface_id: '%55', session_id: null, created_at: '' }] });
  const config = { state_directory: join(directory, 'state'),
    sources: [{ id: 'cmux', type: 'cmux', name: 'cmux', enabled: true, access: 'control', url: upstream.url, token: 'upstream-secret', device_id: 'hub' }] };
  const [share] = await store.read();
  // The owner's %9 is theirs alone at first.
  assert.deepEqual((await relay.call('g', 'surface.list', { workspace_id: own.workspace_id })).surfaces.map((s) => s.id), [own.surface_id]);
  await assert.rejects(adoptShareTerminals(config, store, share, ['surface:404']), /没有终端 surface:404/);
  // By cmux's ref; %55, closed in cmux meanwhile, leaves the record.
  assert.deepEqual((await adoptShareTerminals(config, store, share, ['surface:9'])).map((s) => s.id), ['%9']);
  const [after] = await store.read();
  assert.deepEqual(after.terminals.map((terminal) => [terminal.surface_id, terminal.adopted === true]), [['%1', false], ['%9', true]]);
  assert.deepEqual(await adoptShareTerminals(config, store, after), []);
  let surfaces = [];
  for (let i = 0; i < 40 && surfaces.length < 2; i++) { ({ surfaces } = await relay.call('g', 'surface.list', { workspace_id: own.workspace_id })); if (surfaces.length < 2) await delay(100); }
  assert.deepEqual(surfaces.map((s) => s.id), [own.surface_id, scoped('cmux', '%9')]);
  await relay.call('g', 'surface.send_key', { ...own, surface_id: scoped('cmux', '%9'), key: 'ctrl-g' });
  assert.deepEqual(upstream.sent().map((c) => [c.params.surface_id, c.params.key]), [['%9', 'ctrl-g']]);
  // A confined share's guests stay with its sandboxed Claude.
  await assert.rejects(adoptShareTerminals(config, store, { ...share, full: false }), /完整权限/);
});

test('a confined share without its settings adds no terminal', async (t) => {
  const { relay, upstream, settings } = await withTerminals(t);
  await rm(settings);
  await assert.rejects(relay.call('g', 'surface.create', { workspace_id: own.workspace_id }), { code: 'share_terminal_failed' });
  assert.equal(upstream.calls.some((c) => c.method === 'surface.create'), false);
});

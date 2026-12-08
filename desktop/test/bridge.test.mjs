import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/bridge.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup(handler = async () => {}) {
  const calls = [];
  const window = { __TAURI__: { core: {
    Channel: class {},
    invoke(command, args) { calls.push({ command, args }); return handler(command, args); },
  } } };
  vm.runInNewContext(source, { window });
  return { bridge: window.panecastDesktop, calls };
}

test('native socket events arrive through one channel and sends retain order', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { bridge, calls } = setup(async (command, args) => {
    if (command === 'socket_send' && args.data === 'hello') await gate;
  });
  const events = [];
  const unsubscribe = bridge.onSocket(event => events.push(event));
  await bridge.connectSocket('socket', 'wss://example.com/v1/ws', ['cmuxremote.v1'], { Authorization: 'Bearer test' });
  const channel = calls[0].args.onEvent;
  channel.onmessage({ id: 'socket', type: 'open' });
  bridge.sendSocket('socket', 'hello');
  bridge.sendSocket('socket', 'rpc');
  await tick();
  assert.deepEqual(calls.filter(call => call.command === 'socket_send').map(call => call.args.data), ['hello']);
  release(); await tick();
  assert.deepEqual(calls.filter(call => call.command === 'socket_send').map(call => call.args.data), ['hello', 'rpc']);
  channel.onmessage({ id: 'socket', type: 'message', data: '终端输出' });
  assert.equal(events[1].data, '终端输出');
  unsubscribe();
  channel.onmessage({ id: 'socket', type: 'close', code: 1000 });
  assert.equal(events.length, 2);
  assert.throws(() => bridge.sendSocket('socket', 'late'), /连接已断开/);
});

test('failed IPC send closes the socket and does not send queued terminal input', async () => {
  const { bridge, calls } = setup(async command => {
    if (command === 'socket_send') throw new Error('queue full');
  });
  const events = [];
  bridge.onSocket(event => events.push(event));
  await bridge.connectSocket('socket', 'wss://example.com/v1/ws', ['cmuxremote.v1'], { Authorization: 'Bearer test' });
  bridge.sendSocket('socket', 'first'); bridge.sendSocket('socket', 'second');
  await tick();
  assert.equal(calls.filter(call => call.command === 'socket_send').length, 1);
  assert.equal(events.at(-1).code, 1006);
  assert.equal(calls.at(-1).command, 'socket_close');
});

test('clipboard writes use native IPC after an asynchronous operation', async () => {
  const { bridge, calls } = setup(async command => command === 'clipboard_write');
  await tick();
  assert.equal(await bridge.writeClipboard('复制终端内容'), true);
  assert.equal(calls[0].args.text, '复制终端内容');
});

test('completion notifications preserve the target and use the native notification boundary', async () => {
  const { bridge, calls } = setup(async () => true);
  const options = { title: '对话已完成', body: '测试通过', computerId: 'computer', workspaceId: 'workspace', surfaceId: 'surface' };
  assert.equal(await bridge.notify(options), true);
  assert.equal(calls[0].command, 'desktop_notify');
  assert.equal(calls[0].args.options, options);
  await bridge.openNotificationSettings();
  assert.equal(calls[1].command, 'notification_settings');
});

test('HTTP cancellation before native registration is delivered once registered', async () => {
  let finish;
  const response = new Promise(resolve => { finish = resolve; });
  const { bridge, calls } = setup(async command => command === 'request' ? response : undefined);
  const pending = bridge.request('http', 'https://example.com/v1/health', {});
  bridge.abortRequest('http');
  assert.equal(calls.length, 1);
  calls[0].args.onStarted.onmessage();
  assert.equal(calls[1].command, 'abort_request');
  finish({ status: 200, body: '{}' }); await pending;
  bridge.abortRequest('http');
  assert.equal(calls.length, 2);
});

test('menu items arrive by id and closing the window goes back to native code', async () => {
  const listened = [], emitted = [];
  const window = { __TAURI__: {
    core: { Channel: class {}, invoke: async () => {} },
    event: {
      listen: async (name, handler) => { listened.push({ name, handler }); return () => { listened.find(item => item.handler === handler).stopped = true; }; },
      emit: async (name, payload) => { emitted.push({ name, payload }); },
    },
  } };
  vm.runInNewContext(source, { window });
  const bridge = window.panecastDesktop;
  const ids = [];
  const stop = bridge.onMenu(id => ids.push(id));
  await tick();
  const menu = listened.find(item => item.name === 'panecast-menu');
  menu.handler({ payload: 'new-terminal' });
  menu.handler({ payload: { id: 'not a string' } });
  assert.deepEqual(ids, ['new-terminal']);
  stop();
  assert.equal(menu.stopped, true);
  menu.handler({ payload: 'find' });
  assert.deepEqual(ids, ['new-terminal']);
  bridge.closeWindow();
  assert.deepEqual(emitted, [{ name: 'panecast-close-window', payload: undefined }]);
});

test('keeping the app awake goes to the native App Nap guard with a strict flag', async () => {
  const { bridge, calls } = setup(async () => {});
  await bridge.keepAwake(true);
  await bridge.keepAwake('yes');
  await bridge.keepAwake(false);
  assert.deepEqual(calls.map(call => [call.command, call.args.active]), [['keep_awake', true], ['keep_awake', false], ['keep_awake', false]]);
});

test('file tree calls reach their native commands with the given arguments only', async () => {
  const { bridge, calls } = setup(async command => command === 'start_file_drag' ? true : command === 'show_local_file' ? false : '/cache/a.pdf');
  assert.equal(await bridge.fetchDragFile('https://files.example/a.pdf', 'a.pdf'), '/cache/a.pdf');
  assert.equal(await bridge.startFileDrag('/cache/a.pdf'), true);
  assert.equal(await bridge.showLocalFile('/Users/me/a.pdf', 'yes'), false);
  await bridge.downloadFile('https://files.example/b.docx', 'b.docx');
  await bridge.quickLook('/cache/a.pdf');
  await bridge.readTextFile('/cache/a.html');
  await bridge.setWindowBackground('#f5f1e8');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { command: 'fetch_drag_file', args: { url: 'https://files.example/a.pdf', name: 'a.pdf' } },
    { command: 'start_file_drag', args: { path: '/cache/a.pdf' } },
    { command: 'show_local_file', args: { path: '/Users/me/a.pdf', reveal: false } },
    { command: 'download_shared_file', args: { url: 'https://files.example/b.docx', name: 'b.docx' } },
    { command: 'quick_look', args: { path: '/cache/a.pdf' } },
    { command: 'read_text_file', args: { path: '/cache/a.html' } },
    { command: 'set_window_background', args: { color: '#f5f1e8' } },
  ]);
});

test('folder sync names folders by id and passes operations through', async () => {
  const { bridge, calls } = setup(async () => null);
  await bridge.folderSync('scan', { id: 'abc', exclude: ['node_modules'] });
  await bridge.folderSync('roots');
  await bridge.pickSyncFolder('选择要同步的文件夹');
  await bridge.revealSyncFolder('abc');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { command: 'folder_sync', args: { op: 'scan', args: { id: 'abc', exclude: ['node_modules'] } } },
    { command: 'folder_sync', args: { op: 'roots', args: {} } },
    { command: 'folder_sync_pick', args: { message: '选择要同步的文件夹' } },
    { command: 'folder_sync_reveal', args: { id: 'abc' } },
  ]);
});

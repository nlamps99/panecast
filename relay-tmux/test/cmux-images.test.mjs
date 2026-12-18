import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { parseConversation, summaryItems } from '../src/hub/terminal-conversation.mjs';
import { mobileItem } from '../src/hub/codex-history.mjs';
import { createHub } from '../src/hub/server.mjs';
import { scoped } from '../src/hub/ids.mjs';
import { RpcPeer } from '../src/hub/rpc.mjs';

const ONE_BY_ONE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('Claude conversation records materialize pasted images and preserve Read image paths', async () => {
  const sessionId = '11111111-2222-3333-4444-555555555555';
  const records = [
    {
      offset: 0,
      value: {
        type: 'user',
        sessionId,
        uuid: 'u1',
        parentUuid: null,
        timestamp: '2026-12-14T00:00:01Z',
        message: {
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: ONE_BY_ONE_PNG } },
            { type: 'text', text: '看看这个界面' },
          ],
        },
      },
    },
    {
      offset: 1,
      value: {
        type: 'assistant',
        sessionId,
        uuid: 'a1',
        parentUuid: 'u1',
        timestamp: '2026-12-14T00:00:02Z',
        message: {
          content: [
            { type: 'tool_use', id: 'tool-read-1', name: 'Read', input: { file_path: '/Users/me/project/out/chart.png' } },
          ],
        },
      },
    },
    {
      offset: 2,
      value: {
        type: 'user',
        sessionId,
        uuid: 'u2',
        parentUuid: 'a1',
        timestamp: '2026-12-14T00:00:03Z',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool-read-1',
              content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: ONE_BY_ONE_PNG } }],
            },
          ],
        },
      },
    },
    {
      offset: 3,
      value: {
        type: 'assistant',
        sessionId,
        uuid: 'a2',
        parentUuid: 'u2',
        timestamp: '2026-12-14T00:00:04Z',
        message: {
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: '图片已经看过了。' }],
        },
      },
    },
  ];

  const parsed = parseConversation(records, 'claude', sessionId);
  assert.equal(parsed.active, false);
  const imageMsg = parsed.items.find((i) => i.id === 'u1:0');
  assert.ok(imageMsg?.images?.length === 1);
  assert.equal(imageMsg.images[0].mime_type, 'image/png');
  assert.ok(existsSync(imageMsg.images[0].path));
  assert.equal((await readFile(imageMsg.images[0].path)).toString('base64'), ONE_BY_ONE_PNG);

  const readTool = parsed.items.find((i) => i.id === 'tool-read-1');
  assert.deepEqual(readTool.images, [{ path: '/Users/me/project/out/chart.png' }]);
  assert.equal(readTool.text, '[图片]');

  const summary = summaryItems(parsed.items);
  assert.ok(summary.every((item) => item.images === undefined), 'summary omits image metadata');
});

test('Codex and Antigravity records preserve localImage paths and data-URL images', () => {
  const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const codex = parseConversation([
    {
      offset: 0,
      value: {
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          turn_id: 't1',
          item: {
            id: 'u1',
            type: 'userMessage',
            content: [
              { type: 'localImage', path: '/Users/me/shot.png' },
              { type: 'input_image', image_url: `data:image/png;base64,${ONE_BY_ONE_PNG}` },
              { type: 'text', text: 'check both' },
            ],
          },
        },
      },
    },
  ], 'codex', sessionId);

  assert.equal(codex.items.length, 1);
  assert.equal(codex.items[0].images.length, 2);
  assert.equal(codex.items[0].images[0].path, '/Users/me/shot.png');
  assert.ok(existsSync(codex.items[0].images[1].path));

  const mobile = mobileItem({
    id: 'm1',
    type: 'userMessage',
    content: [{ type: 'localImage', path: '/Users/me/a.webp' }, { type: 'text', text: 'hi' }],
  });
  assert.deepEqual(mobile.images, [{ path: '/Users/me/a.webp' }]);

  const agy = parseConversation([
    { offset: 0, value: { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>看图</USER_REQUEST>' } },
    {
      offset: 1,
      value: {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'RUNNING',
        content: '',
        tool_calls: [{ name: 'read_file', args: { Path: '"/Users/me/diagram.png"' } }],
      },
    },
    { offset: 2, value: { step_index: 2, type: 'GENERIC', status: 'DONE', content: 'image loaded' } },
  ], 'antigravity', sessionId);
  const call = agy.items.find((i) => i.type === 'toolExecution');
  assert.deepEqual(call.images, [{ path: '/Users/me/diagram.png' }]);
});

test('Codex\'s own image tool output (exec, view_image) keeps its images, and a reused cache file is marked as just used', async () => {
  const sessionId = 'aaaaaaaa-bbbb-cccc-dddd-ffffffffffff';
  const image = { type: 'input_image', image_url: `data:image/png;base64,${ONE_BY_ONE_PNG}`, detail: 'original' };
  const records = [
    { offset: 0, value: { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '看看截图' }] } } },
    { offset: 1, value: { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'const i = await view_image({path: "/tmp/shot.png"}); image(i.image_url);' } } },
    { offset: 2, value: { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'Script completed' }, image] } } },
    { offset: 3, value: { type: 'response_item', payload: { type: 'function_call', name: 'view_image', call_id: 'c2', arguments: '{"path":"/tmp/other.png"}' } } },
    { offset: 4, value: { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c2', output: [image] } } },
  ];
  const parsed = parseConversation(records, 'codex', sessionId);
  const exec = parsed.items.find((i) => i.tool === 'exec');
  assert.equal(exec.type, 'commandExecution');
  assert.equal(exec.images.length, 1);
  assert.ok(existsSync(exec.images[0].path));
  const view = parsed.items.find((i) => i.tool === 'view_image');
  assert.deepEqual(view.images, [{ path: '/tmp/other.png' }]);
  // Parsing again reuses the file and moves it to the front of the sweep.
  const { utimes, stat } = await import('node:fs/promises');
  await utimes(exec.images[0].path, new Date(0), new Date(0));
  const again = parseConversation(records, 'codex', sessionId).items.find((i) => i.tool === 'exec');
  assert.equal(again.images[0].path, exec.images[0].path);
  assert.ok((await stat(exec.images[0].path)).mtimeMs > Date.now() - 60_000);
});

test('HubSession enriches cmux filePreview surfaces and serves surface.snapshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'panecast-cmux-images-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previewFile = join(dir, 'preview.png');
  const windowShotFile = join(dir, 'window-shot.jpg');
  const pngBytes = Buffer.from(ONE_BY_ONE_PNG, 'base64');
  await writeFile(previewFile, pngBytes);
  await writeFile(windowShotFile, pngBytes);

  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(async () => { for (const ws of server.clients) ws.terminate(); await new Promise((r) => server.close(r)); });

  server.on('connection', (ws) => ws.on('message', async (raw) => {
    const m = JSON.parse(raw);
    if (!m.method || m.id == null) return;
    if (m.method === 'workspace.list') {
      ws.send(JSON.stringify({ id: m.id, ok: true, result: { workspaces: [{ id: 'ws-1', title: 'Images', selected: true }] } }));
      return;
    }
    if (m.method === 'surface.list') {
      ws.send(JSON.stringify({
        id: m.id,
        ok: true,
        result: {
          surfaces: [
            { id: 'surf-img', title: 'preview.png', type: 'filepreview', focused: true },
            { id: 'surf-web', title: 'Docs', type: 'browser', focused: false },
            { id: 'surf-term', title: 'zsh', type: 'terminal', focused: false },
          ],
        },
      }));
      return;
    }
    if (m.method === 'mobile.workspace.list') {
      ws.send(JSON.stringify({
        id: m.id,
        ok: true,
        result: {
          workspaces: [{
            id: 'ws-1',
            surfaces: [{ surface_id: 'surf-img', kind: 'file_preview', title: 'preview.png', is_focused: true, file_path: previewFile }],
          }],
        },
      }));
      return;
    }
    if (m.method === 'project.list') {
      ws.send(JSON.stringify({ id: m.id, ok: false, error: { code: 'internal_error', message: '终端未提供项目目录' } }));
      return;
    }
    if (m.method === 'browser.screenshot') {
      ws.send(JSON.stringify({ id: m.id, ok: true, result: { png_base64: ONE_BY_ONE_PNG } }));
      return;
    }
    if (m.method === 'window.screenshot') {
      await writeFile(windowShotFile, pngBytes);
      ws.send(JSON.stringify({ id: m.id, ok: true, result: { path: windowShotFile, width: 800, height: 600 } }));
      return;
    }
    ws.send(JSON.stringify({ id: m.id, ok: true, result: {} }));
  }));

  const hub = await createHub({
    state_directory: join(dir, 'hub'),
    lan: { pairing_code: 'pair-secret' },
    port: 0,
    sources: [{ id: 'cmux', type: 'cmux', name: 'cmux', url: `ws://127.0.0.1:${server.address().port}`, token: 't', device_id: 'hub' }],
  });
  const addr = await hub.start();
  t.after(() => hub.close());
  const reg = await (await fetch(`http://127.0.0.1:${addr.port}/v1/devices/me/register`, {
    method: 'POST',
    body: JSON.stringify({ pairing_code: 'pair-secret', client_id: 'phone', device_name: 'Phone' }),
  })).json();
  const peer = new RpcPeer({
    url: `ws://127.0.0.1:${addr.port}/v1/ws`,
    token: reg.token,
    protocols: ['cmuxremote.v1'],
    hello: { deviceId: reg.device_id, protocolVersion: 1 },
  });
  await peer.connect();
  t.after(() => peer.close());

  const wsId = scoped('cmux', 'ws-1');
  const listed = await peer.call('surface.list', { workspace_id: wsId });
  const imgSurface = listed.surfaces.find((s) => s.type === 'filepreview');
  assert.equal(imgSurface.file_path, previewFile);

  // project.list and project.read work even when the target surface is a filepreview panel.
  const folder = await peer.call('project.list', { workspace_id: wsId, surface_id: imgSurface.id, path: '' });
  assert.ok(folder.entries.some((e) => e.name === 'preview.png'));
  const readRel = await peer.call('project.read', { workspace_id: wsId, surface_id: imgSurface.id, path: 'preview.png' });
  assert.equal(readRel.data_base64, ONE_BY_ONE_PNG);

  // surface.snapshot works for browser, filepreview, and terminal (cleaning up temporary window screenshot).
  const webShot = await peer.call('surface.snapshot', { workspace_id: wsId, surface_id: scoped('cmux', 'surf-web') });
  assert.equal(webShot.mime_type, 'image/png');
  assert.equal(webShot.data_base64, ONE_BY_ONE_PNG);

  const termShot = await peer.call('surface.snapshot', { workspace_id: wsId, surface_id: scoped('cmux', 'surf-term') });
  assert.equal(termShot.mime_type, 'image/jpeg');
  assert.equal(termShot.width, 800);
  assert.equal(existsSync(windowShotFile), false, 'temporary window screenshot is unlinked after reading');
});

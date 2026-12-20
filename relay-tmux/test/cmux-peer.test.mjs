import test from 'node:test';
import assert from 'node:assert/strict';
import { HubSession } from '../src/hub/session.mjs';
import { SourceRegistry } from '../src/hub/registry.mjs';
import { scoped } from '../src/hub/ids.mjs';
import { cmuxPollDelay } from '../src/hub/cmux-peer.mjs';

function classic(t, request) {
  const registry = new SourceRegistry([{ id: 'cmux', type: 'cmux', url: 'ws://127.0.0.1:4399/v1/ws', token: 'fixture', device_id: 'hub' }]);
  const session = new HubSession(registry, {}, () => {}, () => {}, () => {});
  t.after(() => { session.dispose(); registry.close(); });
  const peer = session.client('cmux');
  peer.connect = async () => {};
  peer.request = request;
  return session;
}

const wrapped = { code: 'internal_error', message: 'rpc(SharedKit.RPCError(code: "rate_limited", message: "Polling rate limited for this connection", data: Optional(SharedKit.JSONValue.object(["retry_after_ms": SharedKit.JSONValue.int(17)]))))' };
const limited = { code: 'rate_limited', data: { retry_after_ms: 12 } };

test('phone refresh keeps classic windows and tabs when cmux throttles concurrent list calls', async (t) => {
  assert.equal(cmuxPollDelay(wrapped), 17);
  assert.equal(cmuxPollDelay(limited), 12);
  const calls = [];
  const session = classic(t, async (method, params) => {
    calls.push(method);
    if (calls.indexOf(method) === calls.length - 1) throw method === 'workspace.list' ? limited : wrapped;
    if (method === 'window.list') return { windows: [{ id: 'w', workspace_count: 1 }] };
    if (method === 'workspace.list') return { workspaces: [{ id: 'a' }] };
    if (method === 'surface.list') return { surfaces: [{ id: params.workspace_id + '-tab' }] };
  });
  const [{ windows }, { workspaces }, { sources }] = await Promise.all(
    ['window.list', 'workspace.list', 'source.list'].map((method) => session.dispatch(method, {})));
  assert.equal(windows[0].id, scoped('cmux', 'w'));
  assert.equal(workspaces[0].id, scoped('cmux', 'a'));
  assert.equal(sources[0].status, 'online');
  assert.equal(calls.filter((m) => m === 'workspace.list').length, 2, 'status and listing share one poll and retry');
  const tabs = await Promise.all(['a', 'b'].map((id) => session.dispatch('surface.list', { workspace_id: scoped('cmux', id) })));
  assert.deepEqual(tabs.map((out) => out.surfaces[0].id), [scoped('cmux', 'a-tab'), scoped('cmux', 'b-tab')]);
});

test('only throttling can keep a recent window visible, and input is never retried', async (t) => {
  let failure, writes = 0;
  const session = classic(t, async (method) => {
    if (method === 'surface.send_text') { writes++; throw wrapped; }
    if (failure) throw failure;
    return { windows: [{ id: 'original' }] };
  });
  const initial = await session.dispatch('window.list', {});
  failure = { code: 'rate_limited', data: { retry_after_ms: 60_000 } };
  assert.deepEqual(await session.dispatch('window.list', {}), initial);
  assert.equal((await session.dispatch('source.list', {})).sources[0].status, 'online');
  await assert.rejects(session.client('cmux').call('surface.send_text', { text: 'a' }), { code: 'internal_error' });
  assert.equal(writes, 1);
  failure = { code: 'internal_error', message: 'connectFailed' };
  assert.deepEqual(await session.dispatch('window.list', {}), { windows: [] });
  assert.equal((await session.dispatch('source.list', {})).sources[0].status, 'offline');
});

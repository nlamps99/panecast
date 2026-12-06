import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CmuxAlerts, alertPayload, cmuxAlert } from '../src/hub/cmux-alerts.mjs';
import { Presence, parseActivity } from '../src/hub/presence.mjs';
import { scoped } from '../src/hub/ids.mjs';
import { PushService, apnsPayload } from '../src/push.mjs';

const finished = { id: 'n1', title: 'Claude Code', subtitle: 'Completed in panecast', body: '测试都通过了，\n  已经推到 main。', workspace_id: 'W1', surface_id: 'S1', tab_title: '修登录页', is_read: false };
const permission = { id: 'n2', title: 'Claude Code', subtitle: 'Permission', body: 'Claude needs your permission to use Bash', workspace_id: 'W1', surface_id: 'S2', tab_title: '后端', is_read: false };
const waiting = { id: 'n3', title: 'Claude Code', subtitle: 'Waiting', body: 'Claude is waiting for your input', workspace_id: 'W1', surface_id: 'S1', tab_title: '修登录页', is_read: false };

test('cmux notifications are sorted into finished turns, questions, idle reminders and the rest', () => {
  assert.deepEqual(cmuxAlert(finished), { kind: 'completed', needsInput: false, state: '已完成', body: '测试都通过了， 已经推到 main。' });
  assert.deepEqual(cmuxAlert(permission), { kind: 'question', needsInput: true, state: '等你确认', body: '想使用 Bash，需要你允许' });
  assert.deepEqual(cmuxAlert(waiting), { kind: 'waiting', needsInput: true, state: '等你回复', body: 'Claude 在等你回复' });
  assert.equal(cmuxAlert({ title: 'Codex', subtitle: 'Completed in app', body: 'Done.' }).kind, 'completed');
  // A finished turn that mentions permissions is still a finished turn.
  assert.equal(cmuxAlert({ title: 'Claude Code', subtitle: 'Completed in x', body: 'Set the approval policy.' }).kind, 'completed');
  assert.deepEqual(cmuxAlert({ title: '任务接口 · 任务', subtitle: '', body: '构建完成' }), { kind: 'other', needsInput: false, state: '任务接口 · 任务', body: '构建完成' });
  assert.equal(cmuxAlert({ title: '', body: '' }), null);
  assert.equal(cmuxAlert({ title: 'Claude Code', subtitle: 'Completed in x', body: 'x'.repeat(500) }).body.length, 240);
});

test('an alert names its terminal and keeps the ids the phone opens', () => {
  const payload = alertPayload('cmux', finished, cmuxAlert(finished), 'Panecast');
  assert.equal(payload.workspace_id, scoped('cmux', 'W1'));
  assert.equal(payload.surface_id, scoped('cmux', 'S1'));
  assert.equal(payload.needs_input, false);
  assert.equal(payload.status, 'completed');
  assert.deepEqual(payload.alert, { title: 'Panecast · 修登录页', subtitle: '已完成', body: '测试都通过了， 已经推到 main。' });
  // source_id and thread_id would make the phone open an agent thread instead of the terminal.
  assert.equal('source_id' in payload, false);
  assert.equal('thread_id' in payload, false);
  assert.equal(alertPayload('cmux', { ...finished, tab_title: 'Panecast' }, cmuxAlert(finished), 'Panecast').alert.title, 'Panecast');
  assert.equal(alertPayload('cmux', { ...finished, tab_title: '' }, cmuxAlert(finished), null).alert.title, 'Claude Code');
});

test('the APNs body shows an alert\'s own words, and the generic line otherwise', () => {
  const own = apnsPayload(alertPayload('cmux', permission, cmuxAlert(permission), 'Panecast'), 'relay');
  assert.deepEqual(own.aps.alert, { title: 'Panecast · 后端', subtitle: '等你确认', body: '想使用 Bash，需要你允许' });
  assert.equal(own.needs_input, true);
  assert.equal(own.relay_id, 'relay');
  assert.equal(own.surface_id, scoped('cmux', 'S2'));
  const generic = apnsPayload({ id: 'x', status: 'completed', workspace_id: 'w' }, 'relay');
  assert.deepEqual(generic.aps.alert, { title: 'Panecast · 任务已完成', body: '打开 Panecast 查看详情。' });
});

function harness({ here = false, notifications = [finished, permission, waiting] } = {}) {
  const pushed = [], timers = [];
  let now = 1_000_000, present = here, list = notifications;
  const peer = { calls: 0, async call(method) {
    this.calls++;
    if (method === 'notification.list') return { notifications: list };
    if (method === 'workspace.list') return { workspaces: [{ id: 'W1', title: 'Panecast' }] };
    throw new Error(method);
  } };
  const alerts = new CmuxAlerts({ push: { notify: async (payload) => { pushed.push(payload); } }, presence: { here: async () => present },
    now: () => now, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  const created = (id) => ({ type: 'event', category: 'notification', name: 'notification.created', payload: { notification_id: id, workspace_id: 'W1', title: null, body: null, redacted_fields: ['title', 'body'] } });
  return { alerts, peer, pushed, timers, created,
    set here(value) { present = value; }, set list(value) { list = value; }, advance(ms) { now += ms; },
    async tick() { const fn = timers.shift(); assert.ok(fn, 'a check is scheduled'); fn(); await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)); } };
}

test('away from every computer, finished turns and questions go to the phone once', async () => {
  const h = harness();
  await h.alerts.receive('cmux', h.created('n1'), h.peer);
  await h.alerts.receive('cmux', h.created('n1'), h.peer);
  await h.alerts.receive('cmux', h.created('n2'), h.peer);
  // Other events and other sources' frames do nothing.
  await h.alerts.receive('cmux', { type: 'event', name: 'notification.read', payload: { notification_id: 'n2' } }, h.peer);
  assert.deepEqual(h.pushed.map((p) => [p.alert.title, p.alert.subtitle]), [['Panecast · 修登录页', '已完成'], ['Panecast · 后端', '等你确认']]);
});

test('Claude\'s idle reminder after a finished turn stays quiet; on its own it is a question', async () => {
  const h = harness();
  await h.alerts.receive('cmux', h.created('n1'), h.peer);
  await h.alerts.receive('cmux', h.created('n3'), h.peer);
  assert.equal(h.pushed.length, 1);
  const alone = harness();
  await alone.alerts.receive('cmux', alone.created('n3'), alone.peer);
  assert.deepEqual(alone.pushed.map((p) => [p.needs_input, p.alert.body]), [[true, 'Claude 在等你回复']]);
});

test('a notification already read in cmux, or gone, is not pushed', async () => {
  const h = harness({ notifications: [{ ...finished, is_read: true }] });
  await h.alerts.receive('cmux', h.created('n1'), h.peer);
  await h.alerts.receive('cmux', h.created('missing'), h.peer);
  assert.equal(h.pushed.length, 0);
});

test('at a computer, a finished turn is not pushed and a question waits until the person leaves', async () => {
  const h = harness({ here: true });
  await h.alerts.receive('cmux', h.created('n1'), h.peer);
  await h.alerts.receive('cmux', h.created('n2'), h.peer);
  assert.equal(h.pushed.length, 0);
  assert.equal(h.alerts.held.size, 1);
  await h.tick();
  assert.equal(h.pushed.length, 0, 'still at the computer');
  h.here = false;
  await h.tick();
  assert.deepEqual(h.pushed.map((p) => p.alert.subtitle), ['等你确认']);
  assert.equal(h.alerts.held.size, 0);
  assert.equal(h.timers.length, 0, 'nothing left to check');
});

test('a held question answered (cleared in cmux) or left too long is dropped', async () => {
  const h = harness({ here: true });
  await h.alerts.receive('cmux', h.created('n2'), h.peer);
  h.list = [finished];
  h.here = false;
  await h.tick();
  assert.equal(h.pushed.length, 0);
  const late = harness({ here: true });
  await late.alerts.receive('cmux', late.created('n2'), late.peer);
  late.advance(31 * 60_000);
  late.here = false;
  await late.tick();
  assert.equal(late.pushed.length, 0);
  assert.equal(late.alerts.held.size, 0);
});

test('presence: a desktop report counts for two minutes, then this Mac\'s own input and lock', async () => {
  let now = 0, local = { idleSeconds: 3600, locked: false };
  const presence = new Presence({ local: async () => local, now: () => now });
  assert.equal(await presence.here(), false);
  presence.report({ active: true });
  assert.equal(await presence.here(), true);
  now += 119_000; assert.equal(await presence.here(), true);
  now += 2_000; assert.equal(await presence.here(), false);
  presence.report({ active: false }); presence.report(null);
  assert.equal(await presence.here(), false);
  local = { idleSeconds: 30, locked: false }; assert.equal(await presence.here(), true);
  local = { idleSeconds: 30, locked: true }; assert.equal(await presence.here(), false);
  const broken = new Presence({ local: () => { throw new Error('no ioreg'); } });
  assert.equal(await broken.here(), false);
  assert.deepEqual(parseActivity('    |   "HIDIdleTime" = 91536753398500\n', '"IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes})'), { idleSeconds: 91536.7533985, locked: false });
  assert.equal(parseActivity('"HIDIdleTime" = 5000000000', '{"CGSSessionScreenIsLocked"=Yes,"x"=1}').locked, true);
  assert.equal(parseActivity('', ''), null);
});

test('alerts pass the phone\'s own notification settings', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'panecast-alerts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sent = [];
  const push = new PushService({ path: join(directory, 'push.json'), relayId: 'r', config: { key_path: 'k', key_id: 'k', team_id: 't', topic: 'app', env: 'prod' },
    send: async (_config, _device, notification) => { sent.push(notification); return { status: 200 }; } });
  await push.receive({ type: 'push.sync', text: '["phone"]' });
  await push.receive({ type: 'push.register', device_id: 'phone', text: JSON.stringify({ apns_token: 'aabb', env: 'prod', preferences: { needs_input_only: true } }) });
  await push.notify(alertPayload('cmux', finished, cmuxAlert(finished), 'Panecast'));
  await push.notify(alertPayload('cmux', permission, cmuxAlert(permission), 'Panecast'));
  assert.deepEqual(sent.map((n) => n.alert.subtitle), ['等你确认']);
});

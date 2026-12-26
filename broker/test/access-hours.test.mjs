import assert from 'node:assert/strict';
import test from 'node:test';
import { AccessHours, accessSchedule } from '../src/access-hours.mjs';

const night = { enabled: true, start: '00:00', end: '06:00', time_zone: 'Asia/Shanghai' };

test('night hours use the configured timezone, inclusive start and exclusive end', () => {
  const hours = accessSchedule(night);
  assert.equal(hours.blocked(Date.parse('2026-12-23T15:59:59.999Z')), false);
  assert.equal(hours.blocked(Date.parse('2026-12-23T16:00:00Z')), true);
  assert.equal(hours.blocked(Date.parse('2026-12-23T21:59:59Z')), true);
  assert.equal(hours.blocked(Date.parse('2026-12-23T22:00:00Z')), false);
  assert.equal(accessSchedule(undefined), null);
  assert.equal(accessSchedule({ enabled: false }), null);
  for (const change of [{ end: night.start }, { start: '24:00' }, { time_zone: 'Nowhere' }, { allow_until: 'forever' }]) {
    assert.throws(() => accessSchedule({ ...night, ...change }));
  }
});

test('overnight rules follow wall time through daylight saving changes', () => {
  const hours = accessSchedule({ ...night, time_zone: 'America/Los_Angeles', start: '23:30' });
  assert.equal(hours.blocked(Date.parse('2026-03-08T07:29:59Z')), false);
  assert.equal(hours.blocked(Date.parse('2026-03-08T07:30:00Z')), true);
  assert.equal(hours.blocked(Date.parse('2026-03-08T12:59:59Z')), true);
  assert.equal(hours.blocked(Date.parse('2026-03-08T13:00:00Z')), false);
  assert.equal(hours.blocked(Date.parse('2026-11-01T08:30:00Z')), true);
  assert.equal(hours.blocked(Date.parse('2026-11-01T09:30:00Z')), true);
  assert.equal(hours.blocked(Date.parse('2026-11-01T14:00:00Z')), false);
});

test('temporary release expires even within one cached clock minute', () => {
  const until = Date.parse('2026-12-23T17:20:30Z');
  const hours = accessSchedule({ ...night, allow_until: until });
  assert.equal(hours.blocked(until - 1), false);
  assert.equal(hours.blocked(until), true);
});

test('each user gets only their own reminder and invalid text cannot disable a rule', async () => {
  const clock = { now: () => Date.parse('2026-12-23T16:00:00Z') };
  const hours = new AccessHours({
    async accessHours(id) { return { ...night, reminder: id === 'a' ? ' 明天见 ' : 42 }; },
  }, clock);
  await Promise.all(['a', 'b'].map(id => hours.refresh(id)));
  assert.match(hours.notice('a').message, /^明天见\n防沉迷提醒：北京时间 06:00/);
  assert.match(hours.notice('b').message, /^防沉迷提醒：北京时间 06:00/);
});

test('parallel reads coalesce, failures retain restrictions and never become a permanent lock', async () => {
  let now = Date.parse('2026-12-23T16:30:00Z'), calls = 0, down = true;
  const cloud = { async accessHours(id) {
    calls++;
    if (down) throw new Error('offline');
    return id === 'alice' ? night : null;
  } };
  const hours = new AccessHours(cloud, { now: () => now, logger: { error() {} } });
  await Promise.all([hours.refresh('alice'), hours.refresh('alice')]);
  assert.equal(calls, 1);
  assert.equal(hours.status('alice'), 'unavailable');
  now += 16_000;
  down = false;
  await Promise.all([hours.refresh('alice'), hours.refresh('bob')]);
  assert.equal(hours.status('alice'), 'blocked');
  assert.equal(hours.status('bob'), 'allowed');
  down = true;
  now += 16_000;
  await Promise.all([hours.refresh('alice'), hours.refresh('bob')]);
  assert.equal(hours.status('alice'), 'blocked');
  assert.equal(hours.status('bob'), 'allowed');
  now += 320_000;
  assert.equal(hours.status('bob'), 'allowed');
  hours.prune();
  assert.equal(hours.status('bob'), 'unavailable');
  down = false;
  await hours.refresh('bob');
  assert.equal(hours.status('bob'), 'allowed');
});

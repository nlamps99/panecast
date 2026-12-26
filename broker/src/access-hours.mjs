// Hexclave's user.server_metadata is writable only by the server/dashboard.
// Evaluate the schedule on the broker clock, including on an existing socket.
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function accessSchedule(value) {
  if (value == null || value.enabled === false) return null;
  const { enabled, start, end, time_zone, allow_until = 0 } = value;
  if (enabled !== true || typeof start !== 'string' || typeof end !== 'string' ||
      !clock.test(start) || !clock.test(end) || start === end ||
      typeof time_zone !== 'string' || !time_zone || time_zone.length > 80 ||
      !Number.isSafeInteger(allow_until) || allow_until < 0) {
    throw new Error('invalid panecast_access_hours');
  }
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: time_zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  // Optional copy must never invalidate or disable an otherwise valid restriction.
  const reminder = typeof value.reminder === 'string' && value.reminder.length <= 48
    ? value.reminder.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trim() : '';
  // Cache the local clock reading, not the temporary exception, on the frame path.
  let minute, localTime;
  return {
    start, end, time_zone, allow_until, reminder,
    blocked(now) {
      if (now < allow_until) return false;
      const current = Math.floor(now / 60_000);
      if (minute !== current) {
        minute = current;
        localTime = formatter.format(now);
      }
      return start < end ? localTime >= start && localTime < end : localTime >= start || localTime < end;
    },
  };
}

// Share one read across all of a user's computers and simultaneous reconnects.
// A failed read must never turn an existing restriction into an unrestricted one.
export class AccessHours {
  constructor(cloud, { now = Date.now, logger = console, refreshMs = 15_000 } = {}) {
    this.cloud = cloud;
    this.now = now;
    this.logger = logger;
    this.refreshMs = refreshMs;
    this.entries = new Map();
  }

  refresh(id) {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = { retryAt: 0 };
      this.entries.set(id, entry);
    }
    if (entry.pending) return entry.pending;
    if (this.now() < entry.retryAt) return;
    entry.pending = this.read(id, entry).finally(() => { delete entry.pending; });
    return entry.pending;
  }

  async read(id, entry) {
    try {
      entry.schedule = accessSchedule(await this.cloud.accessHours(id));
    } catch (error) {
      if (error?.statusCode === 404) delete entry.schedule;
      this.logger.error?.('Could not refresh Panecast access hours');
    }
    entry.retryAt = this.now() + this.refreshMs;
  }

  status(id) {
    // During a transient outage keep enforcing the last known rule for live
    // viewers. A cold start retries until the first verified read.
    const schedule = this.entries.get(id)?.schedule;
    if (schedule === undefined) return 'unavailable';
    return schedule?.blocked(this.now()) ? 'blocked' : 'allowed';
  }

  // Only return fields a viewer needs. Never expose the user's server metadata.
  notice(id) {
    if (this.status(id) !== 'blocked') return null;
    const { start, end, time_zone, reminder } = this.entries.get(id).schedule;
    const zone = time_zone === 'Asia/Shanghai' ? '北京时间' : time_zone;
    return {
      start, end, time_zone, reminder,
      message: (reminder ? reminder + '\n' : '') + `防沉迷提醒：${zone} ${end} 恢复远程访问，休息时段内消息不会发送`,
    };
  }

  prune() {
    for (const [id, entry] of this.entries) {
      if (!entry.pending && this.now() - entry.retryAt > 300_000) this.entries.delete(id);
    }
  }
}

// Installed Panecast clients already display RPC errors in the conversation
// and under the composer. A notice socket is never attached to a computer.
export function refuseDuringBreak(socket, data, notice) {
  if (!notice || !data || socket.readyState !== 1) return;
  // Never forward, retain or echo user input, even for unknown RPC methods.
  if (data.length > 1024 * 1024 || socket.bufferedAmount > 256 * 1024) {
    socket.close(4423, 'panecast_access_hours');
    return;
  }
  let id;
  try { id = JSON.parse(data.toString())?.id; } catch { return; }
  if (typeof id !== 'string' || id.length > 128) return;
  socket.send(JSON.stringify({ id, ok: false, error: {
    code: 'panecast_access_hours', message: notice.message,
    data: { not_sent: true, start: notice.start, end: notice.end, time_zone: notice.time_zone },
  } }));
}

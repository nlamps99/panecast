import { scoped } from './ids.mjs';

/**
 * Phone pushes for cmux's own notifications: Claude Code or Codex finished a
 * turn ("Completed in …"), wants permission, or is waiting for an answer.
 *
 * cmux reports a new notification with its words removed (`redacted_fields`),
 * so the hub cannot tell from the event alone what it says, and never pushed
 * any of them. Here each live `notification.created` is read back with
 * `notification.list` and turned into an alert with the terminal's name and
 * what the agent said.
 *
 * The phone stays quiet while the person is at a computer (`Presence`): a
 * finished turn is not sent at all (the computer already showed it); a
 * question waits, and goes to the phone if they step away before it is
 * answered or read in cmux (answering clears cmux's notification).
 */
const STATE = { question: '等你确认', waiting: '等你回复', completed: '已完成' };
const BODY_LIMIT = 240;
/** Claude Code's idle reminder; right after a finished turn it repeats that turn. */
const WAITING = /^(?:claude|codex) is waiting for your input\.?$/i;
const QUESTION = /needs your (?:permission|approval|input|attention)|\bpermission\b|\bapproval\b|approve|需要你(?:的)?(?:允许|批准|确认|回应|回答)|等待(?:确认|回应|回答|审批)/i;

const clean = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const clip = (text) => (text.length > BODY_LIMIT ? `${text.slice(0, BODY_LIMIT - 1)}…` : text);

/** What one cmux notification is, and the words for the phone; null when it says nothing. */
export function cmuxAlert(notification) {
  const title = clean(notification?.title), subtitle = clean(notification?.subtitle), body = clean(notification?.body);
  if (!title && !body) return null;
  let kind = 'other';
  if (/^completed\b/i.test(subtitle) || /^(?:已)?完成/.test(subtitle)) kind = 'completed';
  else if (WAITING.test(body)) kind = 'waiting';
  else if (QUESTION.test(`${subtitle} ${body}`)) kind = 'question';
  const permission = /^(?:claude|codex) needs your permission to use (.+?)\.?$/i.exec(body);
  const says = kind === 'waiting' ? `${/^codex/i.test(body) ? 'Codex' : 'Claude'} 在等你回复`
    : permission ? `想使用 ${permission[1]}，需要你允许`
    : kind === 'other' && subtitle ? [subtitle, body].filter(Boolean).join('：') : body || subtitle;
  return { kind, needsInput: kind === 'question' || kind === 'waiting', state: STATE[kind] ?? title, body: clip(says) };
}

/** The payload `PushService.notify` takes; ids scoped the way the hub's clients know them. */
export function alertPayload(sourceId, notification, alert, workspaceTitle) {
  const terminal = clean(notification.tab_title), workspace = clean(workspaceTitle);
  const name = workspace && terminal && workspace !== terminal ? `${workspace} · ${terminal}` : terminal || workspace || clean(notification.title) || '终端';
  const workspaceId = scoped(sourceId, notification.workspace_id);
  return {
    // No source_id/thread_id: the phone opens an agent thread for those, a terminal otherwise.
    id: `cmux-alert:${sourceId}:${notification.id}`,
    notification_id: `cmux-alert:${sourceId}:${notification.id}`,
    workspace_id: workspaceId,
    ...(notification.surface_id ? { surface_id: scoped(sourceId, notification.surface_id) } : {}),
    needs_input: alert.needsInput,
    status: alert.needsInput ? 'needs input' : 'completed',
    title: name, body: alert.body,
    alert: { title: name, subtitle: alert.state, body: alert.body },
  };
}

export class CmuxAlerts {
  constructor({ push, presence, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, checkMs = 30_000, holdMs = 30 * 60_000, completionMs = 30 * 60_000 }) {
    Object.assign(this, { push, presence, now, setTimer, clearTimer, checkMs, holdMs, completionMs });
    this.held = new Map(); this.completed = new Map(); this.seen = new Set(); this.polledSources = new Set(); this.timer = null; this.closed = false;
  }

  rememberSeen(key) {
    this.seen.add(key);
    if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value);
  }

  async ingestNotification(sourceId, notification, peer, workspaceCache = null) {
    const id = notification?.id;
    if (typeof id !== 'string' || !id) return null;
    const key = `${sourceId}\n${id}`;
    // Read already: the person is looking at that terminal in cmux.
    if (notification.is_read === true) return null;
    const alert = cmuxAlert(notification);
    if (!alert) return null;
    const terminal = `${sourceId}\n${notification.workspace_id ?? ''}\n${notification.surface_id ?? ''}`;
    for (const [other, at] of this.completed) if (this.now() - at >= this.completionMs) this.completed.delete(other);
    if (alert.kind === 'completed') this.completed.set(terminal, this.now());
    if (alert.kind === 'waiting' && this.completed.has(terminal)) return null;
    let workspaceTitle = workspaceCache?.get(notification.workspace_id) ?? null;
    if (!workspaceTitle && notification.workspace_id) {
      try {
        const { workspaces = [] } = await peer.call('workspace.list', {});
        for (const w of workspaces) if (w?.id) workspaceCache?.set(w.id, w.title ?? null);
        workspaceTitle = workspaces.find((w) => w?.id === notification.workspace_id)?.title ?? null;
      } catch { /* The terminal's own name is enough. */ }
    }
    const payload = alertPayload(sourceId, notification, alert, workspaceTitle);
    if (await this.presence.here()) {
      if (alert.needsInput) { this.held.set(key, { id, peer, payload, until: this.now() + this.holdMs }); this.schedule(); }
      return payload;
    }
    await this.push.notify(payload);
    return payload;
  }

  /** One frame from a classic cmux source; `peer.call` reads the notification back. */
  async receive(sourceId, frame, peer) {
    if (this.closed || frame?.type !== 'event' || frame.name !== 'notification.created') return;
    const id = frame.payload?.notification_id;
    if (typeof id !== 'string' || !id) return;
    const key = `${sourceId}\n${id}`;
    if (this.seen.has(key)) return;
    this.rememberSeen(key);
    const list = (await peer.call('notification.list', {}))?.notifications ?? [];
    const notification = list.find((n) => n?.id === id);
    if (!notification) return;
    await this.ingestNotification(sourceId, notification, peer);
  }

  /**
   * Polls `notification.list` on a cmux 2.0 (`cmux-tui`) source. Historical
   * notifications older than 60s are seeded silently on the first poll after
   * gateway startup so a restart never re-pushes old banners.
   */
  async pollSource(sourceId, peer, onEvent = null) {
    if (this.closed) return;
    const firstPoll = !this.polledSources.has(sourceId);
    let list;
    try { list = (await peer.call('notification.list', {}))?.notifications ?? []; } catch { return; }
    this.polledSources.add(sourceId);
    const nowSec = this.now() / 1000;
    const workspaceCache = new Map();
    for (const notification of list) {
      const id = notification?.id;
      if (typeof id !== 'string' || !id) continue;
      const key = `${sourceId}\n${id}`;
      if (this.seen.has(key)) continue;
      this.rememberSeen(key);
      if (firstPoll && typeof notification.ts === 'number' && nowSec - notification.ts > 60) continue;
      const payload = await this.ingestNotification(sourceId, notification, peer, workspaceCache);
      if (payload && onEvent) {
        await onEvent({
          type: 'event',
          category: 'notification',
          name: 'notification.created',
          payload: {
            id: notification.id,
            notification_id: notification.id,
            ...(notification.workspace_id ? { workspace_id: notification.workspace_id } : {}),
            ...(notification.surface_id ? { surface_id: notification.surface_id } : {}),
            title: payload.title,
            body: payload.body,
            needs_input: payload.needs_input,
            status: payload.status,
            panecast_event_id: `cmux-v2:${notification.id}`,
          },
        });
      }
    }
  }

  schedule() {
    if (this.timer || this.closed || !this.held.size) return;
    this.timer = this.setTimer(() => { void this.check().catch(() => {}).finally(() => { this.timer = null; this.schedule(); }); }, this.checkMs);
    this.timer?.unref?.();
  }

  /** Held questions: dropped once answered, read or stale; sent once the person has left. */
  async check() {
    if (!this.held.size) return;
    const here = await this.presence.here();
    const lists = new Map();
    for (const [key, entry] of [...this.held]) {
      if (this.closed) return;
      if (this.now() > entry.until) { this.held.delete(key); continue; }
      let list = lists.get(entry.peer);
      if (!list) {
        try { list = (await entry.peer.call('notification.list', {}))?.notifications ?? []; } catch { continue; }
        lists.set(entry.peer, list);
      }
      const notification = list.find((n) => n?.id === entry.id);
      if (!notification || notification.is_read === true) { this.held.delete(key); continue; }
      if (here) continue;
      this.held.delete(key);
      await this.push.notify(entry.payload);
    }
  }

  close() { this.closed = true; if (this.timer) this.clearTimer(this.timer); this.timer = null; this.held.clear(); }
}

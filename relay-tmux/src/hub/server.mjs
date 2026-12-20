import { homedir } from 'node:os';
import { join } from 'node:path';
import { createTmuxRelay } from '../server.mjs';
import { SourceRegistry } from './registry.mjs';
import { HubSession } from './session.mjs';
import { GuestSession } from './guest-session.mjs';
import { ShareStore, sharesFile, shareTerminalCommand, shareTitle } from './share.mjs';
import { ShareTasks } from './share-tasks.mjs';
import { ShareFileLinks } from './share-files.mjs';
import { ShareViewports } from './share-viewport.mjs';
import { RpcPeer, localEndpoint } from './rpc.mjs';
import { scoped, scopeResult } from './ids.mjs';
import { WeixinRuntime } from '../weixin/runtime.mjs';
import { SupervisorRuntime } from './supervisor.mjs';
import { CmuxAlerts } from './cmux-alerts.mjs';
import { Presence } from './presence.mjs';

export async function createHub(config, options = {}) {
  const registry = new SourceRegistry(config.sources ?? [], options);
  const effective = { ...config, hub_event_monitor: true, port: config.port ?? 4400, state_directory: config.state_directory ?? join(homedir(), '.cmuxremote', 'hub') };
  const shares = options.shares ?? new ShareStore(sharesFile(effective));
  // One link cache for all guests: a file that did not change is uploaded once.
  const fileLinks = options.fileLinks ?? (effective.broker?.url && effective.broker.relay_id && effective.broker.relay_token ? new ShareFileLinks(effective.broker) : null);
  // Tasks of shares made with --tasks; one cmux connection of its own.
  const taskSession = new HubSession(registry, effective, () => {}, () => {}, () => {});
  const tasks = options.tasks ?? new ShareTasks({ config: effective, shares, fileLinks, client: (id) => taskSession.client(id), shareTerminalCommand,
    async openShareWorkspace(share, command) {
      const client = taskSession.client(share.source_id);
      const created = await client.call('workspace.create', { title: shareTitle({ name: share.name, full: share.full === true, tasks: true }), cwd: share.directory, initial_command: command, focus: false });
      const workspaceId = created.workspace_id ?? created.workspace?.id;
      const surfaceId = created.surface_id ?? ((await client.call('surface.list', { workspace_id: workspaceId })).surfaces ?? []).find((s) => s.type === 'terminal')?.id;
      if (!workspaceId || !surfaceId) throw new Error('cmux 没有返回新工作区');
      return { workspaceId, surfaceId };
    } });
  // Which guests watch which shared terminals, for every guest connection (share-viewport.mjs).
  const viewports = options.viewports ?? new ShareViewports();
  // Whether the person is at a computer: the phone stays quiet then (presence.mjs).
  const presence = options.presence ?? new Presence();
  const relay = await createTmuxRelay(effective, { backend: registry, backendName: 'hub', guestSessions: true, ...(options.push ? { push: options.push } : {}),
    localGateway: options.localGateway ?? join(effective.state_directory, 'local-gateway.json'),
    allowInboxEvent: (frame) => !frame.payload?.source_id || registry.sources.has(frame.payload.source_id),
    createSession: ({ send, close, notify, meta = {} }) => meta.guest
      ? new GuestSession(registry, effective, send, close, notify, { shares, fileLinks, tasks, viewports, deviceId: meta.deviceId, shareId: meta.guest.shareId })
      : new HubSession(registry, effective, send, close, notify, { fileLinks, presence }) });
  // cmux's notifications, read back and pushed to the phone (cmux-alerts.mjs).
  const alerts = options.alerts ?? new CmuxAlerts({ push: relay.push, presence });
  const supervisor = new SupervisorRuntime(registry, effective, options.supervisor);
  const weixin = new WeixinRuntime(registry, effective, relay.journal, { ...options.weixin, supervisor });
  const monitors = new Map();
  let timer, monitoring = false;
  const unlisten = registry.onEvent((frame) => { void relay.ingestEvent(frame).catch(() => {}); });
  const forward = (id, frame, replay = false) => {
    if (frame.type !== 'event' || !registry.sources.has(id)) return Promise.resolve();
    const value = scopeResult(id, frame);
    value.payload = { ...value.payload, source_id: id };
    if (frame.payload?.id) value.payload.id = scoped(id, frame.payload.id);
    if (frame.payload?.panecast_event_id) value.payload.panecast_origin_event_id = `${id}:${frame.payload.panecast_event_id}`;
    return relay.ingestEvent(value, { replay });
  };
  async function monitor() {
    if (monitoring) return; monitoring = true;
    try {
      for (const [id, peer] of monitors) {
        const source = registry.sources.get(id);
        if (!source || source.config !== peer.sourceConfig || peer.closed) { peer.close(); monitors.delete(id); }
      }
      for (const { config: c } of registry.sources.values()) {
        if (c.type === 'codex') {
          void registry.codex(c.id).connection().catch(() => {});
        } else if (c.type === 'cmux-tui' && Number(c.cmux_version) >= 2) {
          const peer = { call: (method, params) => registry.backend(c.id).dispatch(method, params) };
          void alerts.pollSource(c.id, peer, (frame) => forward(c.id, frame)).catch(() => {});
        } else if (c.type === 'cmux' && !monitors.has(c.id)) {
          const peer = new RpcPeer({ url: localEndpoint(c.url), token: c.token, protocols: ['cmuxremote.v1'], hello: { protocolVersion: 1, appVersion: 'panecast-hub/0.1', deviceId: c.device_id } });
          peer.sourceConfig = c; monitors.set(c.id, peer);
          peer.onMessage((frame) => { void forward(c.id, frame).catch(() => {}); void alerts.receive(c.id, frame, peer).catch(() => {}); });
          void peer.connect().then(async () => {
            // Catch retained notifications missed while this source connection
            // was down. Origin IDs make these stable in the hub journal.
            let cursor, head;
            for (let page = 0; page < 20; page++) {
              const result = await peer.call('inbox.sync', { cursor, until_cursor: head, limit: 100 });
              for (const event of result.events ?? []) await forward(c.id, event, true);
              cursor = result.next_cursor; head = result.head_cursor;
              if (!result.has_more) break;
            }
          }).catch(() => {});
        }
      }
    } finally { monitoring = false; }
  }
  return { ...relay, registry,
    async start() { const address = await relay.start(); await monitor(); timer = setInterval(() => void monitor(), 5000); timer.unref(); await supervisor.start(); weixin.start(); tasks.start(); return address; },
    async close() { clearInterval(timer); unlisten(); alerts.close(); tasks.close(); taskSession.dispose(); await weixin.close(); await supervisor.close(); for (const peer of monitors.values()) peer.close(); monitors.clear(); registry.close(); await relay.close(); },
    reloadSources(sources) { registry.reload(sources); void monitor(); },
  };
}

// Two loopback computers, for switching between them on the phone:
// qa-study (broker on 4486) with workspace 书房项目 and qa-office (4487) with
// 办公室项目. Each terminal shows SCREEN_<name>. GET http://127.0.0.1:4485/notify-study
// makes qa-study report a finished turn to every phone connected to it.
import { createBrokerServer } from '../../../broker/src/server.mjs';
import { createTmuxRelay, RelaySession } from '../../../relay-tmux/src/server.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const directory = await mkdtemp(join(tmpdir(), 'panecast-switch-ui-'));
const computers = [
  { relayId: 'qa-study', port: 4486, workspace: '书房项目', screen: 'SCREEN_STUDY' },
  { relayId: 'qa-office', port: 4487, workspace: '办公室项目', screen: 'SCREEN_OFFICE' },
];
const stops = [];
for (const computer of computers) {
  computer.sessions = new Set();
  class Session extends RelaySession {
    constructor(...args) { super(...args); computer.sessions.add(this); }
    async dispatch(method, p) {
      if (method === 'window.list') return { windows: [{ id: 'w', key: true }] };
      if (method === 'workspace.list') return { workspaces: [{ id: `ws-${computer.relayId}`, title: computer.workspace, selected: true }] };
      if (method === 'surface.list') return { surfaces: [{ id: `s-${computer.relayId}`, title: 'claude', type: 'terminal', focused: true }] };
      if (method === 'surface.subscribe') {
        const rows = [computer.screen, '$ ready'];
        this.send({ type: 'screen.full', surface_id: p.surface_id, rev: 1, rows, cols: 60, rowsCount: rows.length, cursor: { x: 2, y: 1 } });
        return {};
      }
      if (['surface.unsubscribe', 'surface.focus', 'workspace.select', 'terminal.replay'].includes(method)) return {};
      if (method === 'surface.history') return { rows: [], next_cursor: null };
      if (method === 'terminal.conversation') return { available: false };
      return super.dispatch(method, p);
    }
    dispose() { computer.sessions.delete(this); return super.dispose?.(); }
  }
  const broker = await createBrokerServer({ host: '127.0.0.1', port: computer.port, relayId: computer.relayId, relayToken: 'qa-relay-only',
    pairingCode: 'qa-pair-only', dataFile: join(directory, `${computer.relayId}-devices.json`), logger: { error() {} } });
  await broker.listen();
  const config = { state_directory: join(directory, computer.relayId), broker: { url: `http://127.0.0.1:${computer.port}`, relay_id: computer.relayId, relay_token: 'qa-relay-only' } };
  const relay = await createTmuxRelay(config, { backend: {}, createSession: ({ send, close, notify }) => new Session({}, config, send, close, notify) });
  await relay.start();
  stops.push(async () => { await relay.close(); await broker.close(); });
}

let sent = 0;
const control = http.createServer((req, res) => {
  if (req.url === '/notify-study') {
    const study = computers[0];
    sent++;
    for (const session of study.sessions) {
      session.send({ type: 'event', category: 'notification', name: 'notification.created', payload: {
        id: `done-study-${sent}`, workspace_id: 'ws-qa-study', surface_id: 's-qa-study', state: 'completed',
        title: '对话已完成', subtitle: '书房项目 · claude', body: '书房的任务做完了', ts: Date.now() / 1000 } });
    }
    console.log(`notify-study #${sent} to ${study.sessions.size} connection(s)`);
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ sent, connections: Object.fromEntries(computers.map((c) => [c.relayId, c.sessions.size])) }));
});
await new Promise((resolve) => control.listen(4485, '127.0.0.1', resolve));
console.log('Computer switch fixture ready: qa-study on 4486, qa-office on 4487, control on 4485');
const stop = async () => { for (const s of stops) await s(); await new Promise((resolve) => control.close(resolve)); await rm(directory, { recursive: true, force: true }); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);

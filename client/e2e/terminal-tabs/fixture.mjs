// A loopback computer with one workspace of twelve terminals in the first of
// eight cmux windows, for the phone's terminal tab row and window chips:
// switching to an item far along a row must keep the row where it is, with the
// chosen one in view. Broker on 4483.
import { createBrokerServer } from '../../../broker/src/server.mjs';
import { createTmuxRelay, RelaySession } from '../../../relay-tmux/src/server.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4483, W = 60;
const windows = Array.from({ length: 8 }, (_, i) => `w${i + 1}`);
const surfaces = Array.from({ length: 12 }, (_, i) => ({ id: `s${i + 1}`, title: `终端${String(i + 1).padStart(2, '0')}`, type: 'terminal', focused: i === 0 }));
const directory = await mkdtemp(join(tmpdir(), 'panecast-tabs-ui-'));
class Session extends RelaySession {
  async dispatch(method, params) {
    if (method === 'window.list') return { windows: windows.map((id, i) => ({ id, ref: `window:${i + 1}`, key: i === 0, workspace_count: 1 })) };
    if (method === 'workspace.list') {
      const window = params.window_id ?? 'w1', n = windows.indexOf(window) + 1;
      return { window_id: window, workspaces: [window === 'w1' ? { id: 'ws', title: '很多终端', selected: true } : { id: `ws-${window}`, title: `窗口${n}的工作区`, selected: true }] };
    }
    if (method === 'surface.list') return { surfaces: params.workspace_id === 'ws' ? surfaces : [{ id: `s-${params.workspace_id}`, title: `${params.workspace_id}终端`, type: 'terminal', focused: true }] };
    if (method === 'surface.subscribe') {
      const title = surfaces.find((s) => s.id === params.surface_id)?.title ?? '?';
      const rows = [`SCREEN_${title}`, '$ '];
      this.send({ type: 'screen.full', surface_id: params.surface_id, rev: 1, rows, cols: W, rowsCount: rows.length, cursor: { x: 2, y: 1 } });
      return {};
    }
    if (['surface.unsubscribe', 'surface.focus', 'workspace.select', 'terminal.replay'].includes(method)) return {};
    if (method === 'surface.history') return { rows: [], next_cursor: null };
    if (method === 'terminal.conversation') return { available: false };
    return super.dispatch(method, params);
  }
}
const broker = await createBrokerServer({ host: '127.0.0.1', port: PORT, relayId: 'qa-tabs', relayToken: 'qa-relay-only',
  pairingCode: 'qa-pair-only', dataFile: join(directory, 'devices.json'), logger: { error() {} } });
await broker.listen();
const config = { state_directory: join(directory, 'hub'), broker: { url: `http://127.0.0.1:${PORT}`, relay_id: 'qa-tabs', relay_token: 'qa-relay-only' } };
const relay = await createTmuxRelay(config, { backend: {}, createSession: ({ send, close, notify }) => new Session({}, config, send, close, notify) });
await relay.start();
console.log(`Terminal tabs fixture ready on localhost:${PORT}`);
const stop = async () => { await relay.close(); await broker.close(); await rm(directory, { recursive: true, force: true }); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);

// A loopback computer showing a Claude Code screen in the colours Claude Code
// prints for a dark terminal (ANSI colours, truecolour greys, dark diff bars),
// for checking the themes, above all the light ones.
import { createBrokerServer } from '../../../broker/src/server.mjs';
import { createTmuxRelay, RelaySession } from '../../../relay-tmux/src/server.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4497, W = 60;
const sgr = (code, text) => `\x1b[${code}m${text}\x1b[0m`;
const grey = (text) => sgr('38;2;153;153;153', text);
const rows = [
  sgr('38;2;215;119;87', '✻') + ' Welcome to ' + sgr('1', 'Claude Code'),
  grey('  cwd: /Users/qa/panecast'), '',
  '> 帮我把终端的配色改成可以自己选',
  '',
  sgr('32', '⏺') + ' ' + sgr('1', 'Update') + '(client/src/ui/themes.ts)',
  grey('  ⎿  Updated client/src/ui/themes.ts with 6 additions'),
  sgr('48;2;31;61;43', sgr('32', '+') + ' const theme = themeById(id);'),
  sgr('48;2;74;31;36', sgr('31', '-') + ' const theme = NIGHT;'),
  '',
  sgr('32', '⏺') + ' 已完成。' + sgr('33', '注意') + '：浅色主题下颜色会自动调整。',
  sgr('2', '  dim text from a tool') + ' ' + sgr('36', 'cyan') + ' ' + sgr('35', 'magenta') + ' ' + sgr('34', 'blue'),
  '',
  '─'.repeat(W), '> ', '─'.repeat(W), grey('  ? for shortcuts'),
];

const directory = await mkdtemp(join(tmpdir(), 'panecast-appearance-ui-'));
class Session extends RelaySession {
  async dispatch(method, params) {
    if (method === 'window.list') return { windows: [{ id: 'w', key: true }] };
    if (method === 'workspace.list') return { workspaces: [{ id: 'ws', title: '外观测试', selected: true }] };
    if (method === 'surface.list') return { surfaces: [{ id: 's', title: 'claude', type: 'terminal', focused: true }] };
    if (method === 'surface.subscribe') {
      this.send({ type: 'screen.full', surface_id: params.surface_id, rev: 1, rows, cols: W, rowsCount: rows.length, cursor: { x: 2, y: rows.length - 3 } });
      return {};
    }
    if (['surface.unsubscribe', 'surface.focus', 'workspace.select', 'terminal.replay'].includes(method)) return {};
    if (method === 'surface.history') return { rows: [], next_cursor: null };
    if (method === 'terminal.conversation') return { available: false };
    return super.dispatch(method, params);
  }
}
const broker = await createBrokerServer({ host: '127.0.0.1', port: PORT, relayId: 'qa-appearance', relayToken: 'qa-relay-only',
  pairingCode: 'qa-pair-only', dataFile: join(directory, 'devices.json'), logger: { error() {} } });
await broker.listen();
const config = { state_directory: join(directory, 'hub'), broker: { url: `http://127.0.0.1:${PORT}`, relay_id: 'qa-appearance', relay_token: 'qa-relay-only' } };
const relay = await createTmuxRelay(config, { backend: {}, createSession: ({ send, close, notify }) => new Session({}, config, send, close, notify) });
await relay.start();
console.log(`Appearance fixture ready on localhost:${PORT}`);
const stop = async () => { await relay.close(); await broker.close(); await rm(directory, { recursive: true, force: true }); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);

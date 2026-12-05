// A loopback computer showing a Claude Code screen with long rows that wrap on
// the phone, for selecting and copying terminal text.
import { createBrokerServer } from '../../../broker/src/server.mjs';
import { createTmuxRelay, RelaySession } from '../../../relay-tmux/src/server.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4494, W = 150;
const pad = (s, n = W) => s + ' '.repeat(Math.max(0, n - [...s].length));
const sgr = (code, text) => `\x1b[${code}m${text}\x1b[0m`;
const dot = sgr('32', '⏺');
const rows = [
  '> 帮我看看为什么手机上的终端画面看起来太小了', '',
  dot + ' ' + sgr('1', 'Read') + '(client/src/ui/TerminalView.tsx)', '  ⎿  Read 506 lines (ctrl+r to expand)', '',
  dot + ' The column count is width ÷ (font size × 0.6). At 13 pt on a 393 pt wide phone that gives 48 columns, while the Mac pane is 150 columns wide,',
  '  so most lines wrap three times. 主要原因是电脑上的面板有 150 列，而手机竖屏只放得下 48 列左右，所以几乎每一行都会被折成三行。', '',
  dot + ' ' + sgr('1', 'Bash') + '(git log --oneline -3)', '  ⎿  3d140b2 Give shared terminals the window\'s size', '     ebd194d Stop reporting finished Claude turns', '',
  '─'.repeat(W), pad('> '), '─'.repeat(W), sgr('2', pad('  ? for shortcuts')),
];

const directory = await mkdtemp(join(tmpdir(), 'panecast-select-ui-'));
class Session extends RelaySession {
  async dispatch(method, params) {
    if (method === 'window.list') return { windows: [{ id: 'w', key: true }] };
    if (method === 'workspace.list') return { workspaces: [{ id: 'ws', title: '选择复制', selected: true }] };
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
const broker = await createBrokerServer({ host: '127.0.0.1', port: PORT, relayId: 'qa-select', relayToken: 'qa-relay-only',
  pairingCode: 'qa-pair-only', dataFile: join(directory, 'devices.json'), logger: { error() {} } });
await broker.listen();
const config = { state_directory: join(directory, 'hub'), broker: { url: `http://127.0.0.1:${PORT}`, relay_id: 'qa-select', relay_token: 'qa-relay-only' } };
const relay = await createTmuxRelay(config, { backend: {}, createSession: ({ send, close, notify }) => new Session({}, config, send, close, notify) });
await relay.start();
console.log(`Terminal select fixture ready on localhost:${PORT}`);
const stop = async () => { await relay.close(); await broker.close(); await rm(directory, { recursive: true, force: true }); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);

// A loopback computer whose terminal runs a Codex session that has just looked
// at a screenshot: the terminal screen shows only Codex's text, while
// `terminal.conversation` reports the image on the turn's exec tool call, as
// the gateway does for Codex's image tool. `project.read` serves the image.
// Broker on 4484.
import { createBrokerServer } from '../../../broker/src/server.mjs';
import { createTmuxRelay, RelaySession } from '../../../relay-tmux/src/server.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4484, W = 60;
const IMAGE = '/Users/qa/.cache/panecast-conversation-images/screenshot.png';
const picture = await readFile(new URL('../../assets/images/icon.png', import.meta.url));
const rows = ['╭' + '─'.repeat(W - 2) + '╮', '│ >_ OpenAI Codex', '╰' + '─'.repeat(W - 2) + '╯', '', '› 看看这个页面的截图哪里不对',
  '', '• Ran exec', '  └ Script completed', '', '• 截图里按钮被挡住了，我来改样式。', '', '› ', '  ? for shortcuts'];
const head = () => ({
  provider: 'codex', name: 'Codex', available: true, conversation_id: 'qa-codex-thread', generation: 'g1', revision: 'r1', active: false,
  items: [
    { id: 't1:u1', type: 'userMessage', content: [{ type: 'text', text: '看看这个页面的截图哪里不对' }] },
    { id: 'c1', type: 'commandExecution', tool: 'exec', command: '', text: 'Script completed', aggregatedOutput: 'Script completed', status: 'completed',
      images: [{ path: IMAGE, mime_type: 'image/png' }] },
    { id: 't1:a1', type: 'agentMessage', text: '截图里按钮被挡住了，我来改样式。', phase: 'final' },
  ],
});

const directory = await mkdtemp(join(tmpdir(), 'panecast-agent-images-ui-'));
class Session extends RelaySession {
  async dispatch(method, params) {
    if (process.env.QA_TRACE) console.log(`call ${method}`);
    if (method === 'window.list') return { windows: [{ id: 'w', key: true }] };
    if (method === 'workspace.list') return { workspaces: [{ id: 'ws', title: '截图查看', selected: true }] };
    if (method === 'surface.list') return { surfaces: [{ id: 's', title: 'codex', type: 'terminal', focused: true }] };
    if (method === 'surface.subscribe') {
      this.send({ type: 'screen.full', surface_id: params.surface_id, rev: 1, rows, cols: W, rowsCount: rows.length, cursor: { x: 2, y: 11 } });
      return {};
    }
    if (['surface.unsubscribe', 'surface.focus', 'workspace.select', 'terminal.replay'].includes(method)) return {};
    if (method === 'surface.history') return { rows: [], next_cursor: null };
    if (method === 'terminal.conversation') { console.log(`terminal.conversation limit=${params.limit}`); return head(); }
    if (method === 'terminal.conversation.batch') return { results: (params.requests ?? []).map(() => ({ ok: true, result: head() })) };
    if (method === 'project.read') {
      console.log(`project.read ${params.path}`);
      if (params.path !== IMAGE) throw Object.assign(new Error('找不到这个文件'), { code: 'not_found' });
      return { name: 'screenshot.png', mime_type: 'image/png', size: picture.length, data_base64: picture.toString('base64') };
    }
    return super.dispatch(method, params);
  }
}
const broker = await createBrokerServer({ host: '127.0.0.1', port: PORT, relayId: 'qa-agent-images', relayToken: 'qa-relay-only',
  pairingCode: 'qa-pair-only', dataFile: join(directory, 'devices.json'), logger: { error() {} } });
await broker.listen();
const config = { state_directory: join(directory, 'hub'), broker: { url: `http://127.0.0.1:${PORT}`, relay_id: 'qa-agent-images', relay_token: 'qa-relay-only' } };
const relay = await createTmuxRelay(config, { backend: {}, createSession: ({ send, close, notify }) => new Session({}, config, send, close, notify) });
await relay.start();
console.log(`Agent images fixture ready on localhost:${PORT}`);
const stop = async () => { await relay.close(); await broker.close(); await rm(directory, { recursive: true, force: true }); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);

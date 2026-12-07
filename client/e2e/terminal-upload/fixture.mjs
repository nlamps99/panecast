// A loopback computer that takes chunked uploads (the real relay's
// `file.upload`, saved in a temporary folder). It writes the file the phone is
// to send, 上传测试.bin (5 MiB and a bit, so it goes as two chunks), to
// /private/tmp/panecast-upload-fixture/; copy it into the simulator's
// 「我的 iPhone」 before the test. When an upload finishes, the fixture compares
// it with that file and shows the verdict on the terminal screen.
import { createBrokerServer } from '../../../broker/src/server.mjs';
import { createTmuxRelay, RelaySession } from '../../../relay-tmux/src/server.mjs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4490, W = 60;
const OUT = '/private/tmp/panecast-upload-fixture';
const NAME = '上传测试.bin';
const rows = ['> 把这个文件传到电脑上', '', '─'.repeat(W), '> ', '─'.repeat(W), '  ? for shortcuts'];

// Bytes that do not compress, so nothing on the way can shrink them.
const source = Buffer.alloc(5 * 1024 * 1024 + 123);
for (let block = 0, at = 0; at < source.length; block++) {
  const hash = createHash('sha256').update(`panecast-upload-${block}`).digest();
  at += hash.copy(source, at);
}
const sha = (data) => createHash('sha256').update(data).digest('hex');
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, NAME), source);

const directory = await mkdtemp(join(tmpdir(), 'panecast-upload-ui-'));
const uploads = join(directory, 'uploads');
class Session extends RelaySession {
  async dispatch(method, params) {
    if (method === 'window.list') return { windows: [{ id: 'w', key: true }] };
    if (method === 'workspace.list') return { workspaces: [{ id: 'ws', title: '上传文件', selected: true }] };
    if (method === 'surface.list') return { surfaces: [{ id: 's', title: 'claude', type: 'terminal', focused: true }] };
    if (method === 'surface.subscribe') {
      this.surface = params.surface_id;
      this.send({ type: 'screen.full', surface_id: params.surface_id, rev: 1, rows, cols: W, rowsCount: rows.length, cursor: { x: 2, y: 3 } });
      return {};
    }
    if (['surface.unsubscribe', 'surface.focus', 'workspace.select', 'terminal.replay'].includes(method)) return {};
    if (method === 'surface.history') return { rows: [], next_cursor: null };
    if (method === 'terminal.conversation') return { available: false };
    if (method === 'file.upload') {
      const chunk = params.upload_id === undefined ? 'single' : `offset ${params.offset}${params.done ? ' done' : ''}`;
      const result = await super.dispatch(method, params);
      console.log(`file.upload ${params.filename ?? ''} ${chunk} ${result.path ?? ''}`.trim());
      if (result.path) {
        const saved = await readFile(result.path);
        const same = saved.equals(source);
        const verdict = `收到 ${params.filename}：${same ? '内容一致' : '内容不一致'}，${saved.length} 字节`;
        console.log(`${verdict} sha256 ${sha(saved)} expected ${sha(source)}`);
        this.send({ type: 'screen.full', surface_id: this.surface ?? 's', rev: 2, rows: [...rows.slice(0, 2), verdict, ...rows.slice(2)], cols: W, rowsCount: rows.length + 1, cursor: { x: 2, y: 4 } });
      }
      return result;
    }
    return super.dispatch(method, params);
  }
}
const broker = await createBrokerServer({ host: '127.0.0.1', port: PORT, relayId: 'qa-upload', relayToken: 'qa-relay-only',
  pairingCode: 'qa-pair-only', dataFile: join(directory, 'devices.json'), logger: { error() {} } });
await broker.listen();
const config = { state_directory: join(directory, 'hub'), upload_directory: uploads,
  broker: { url: `http://127.0.0.1:${PORT}`, relay_id: 'qa-upload', relay_token: 'qa-relay-only' } };
const relay = await createTmuxRelay(config, { backend: {}, createSession: ({ send, close, notify }) => new Session({}, config, send, close, notify) });
await relay.start();
console.log(`Terminal upload fixture ready on localhost:${PORT}; file to send ${join(OUT, NAME)} (${source.length} bytes, sha256 ${sha(source)})`);
const stop = async () => { await relay.close(); await broker.close(); await rm(directory, { recursive: true, force: true }); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);

// A loopback computer whose terminal sits in a small project folder, for
// browsing it on the phone and pulling files. Download links point at an HTTPS
// server on 4496 with a self-signed certificate: trust it on the simulator
// first (`xcrun simctl keychain <device> add-root-cert <cert>`; the path is
// printed and written to /private/tmp/panecast-files-fixture/cert.pem).
import { createBrokerServer } from '../../../broker/src/server.mjs';
import { createTmuxRelay, RelaySession } from '../../../relay-tmux/src/server.mjs';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4495, FILES_PORT = 4496, W = 60;
const CERTS = '/private/tmp/panecast-files-fixture';
const rows = ['> 把报告导出成 PDF 放到项目目录里', '', '⏺ 已写好 报告 (终稿).pdf 和 out/图表.png。', '', '─'.repeat(W), '> ', '─'.repeat(W), '  ? for shortcuts'];

// A one-page PDF, so Quick Look has something real to show.
function pdf(text) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const stream = `BT /F1 24 Tf 40 100 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}
// A 1x1 PNG.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const files = {
  '报告 (终稿).pdf': { data: pdf('Panecast report'), type: 'application/pdf' },
  'notes.md': { data: Buffer.from('# 笔记\n\n- 导出 PDF\n- 画图表\n'), type: 'text/plain' },
  'out/图表.png': { data: png, type: 'image/png' },
};
const listing = (path) => {
  const prefix = path ? `${path}/` : '';
  const names = new Map();
  for (const [file, { data }] of Object.entries(files)) {
    if (!file.startsWith(prefix)) continue;
    const rest = file.slice(prefix.length), [head] = rest.split('/');
    names.set(head, rest.includes('/') ? { name: head, directory: true, size: 0 } : { name: head, directory: false, size: data.length });
  }
  return { root: '/Users/qa/report', path, entries: [...names.values()], truncated: false };
};

await mkdir(CERTS, { recursive: true });
const key = join(CERTS, 'key.pem'), cert = join(CERTS, 'cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '300', '-subj', '/CN=Panecast QA files',
  '-keyout', key, '-out', cert, '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost', '-addext', 'basicConstraints=critical,CA:TRUE',
  '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign', '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
const downloads = createServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'https://127.0.0.1').pathname.replace(/^\/files\//, ''));
  const file = files[name];
  console.log(`download ${request.method} ${name} ${file ? 200 : 404}`);
  if (!file) { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'content-type': file.type, 'content-length': file.data.length }).end(file.data);
});
await new Promise((resolve) => downloads.listen(FILES_PORT, '127.0.0.1', resolve));

const directory = await mkdtemp(join(tmpdir(), 'panecast-files-ui-'));
class Session extends RelaySession {
  async dispatch(method, params) {
    if (method === 'window.list') return { windows: [{ id: 'w', key: true }] };
    if (method === 'workspace.list') return { workspaces: [{ id: 'ws', title: '取回文件', selected: true }] };
    if (method === 'surface.list') return { surfaces: [{ id: 's', title: 'claude', type: 'terminal', focused: true }] };
    if (method === 'surface.subscribe') {
      this.send({ type: 'screen.full', surface_id: params.surface_id, rev: 1, rows, cols: W, rowsCount: rows.length, cursor: { x: 2, y: 5 } });
      return {};
    }
    if (['surface.unsubscribe', 'surface.focus', 'workspace.select', 'terminal.replay'].includes(method)) return {};
    if (method === 'surface.history') return { rows: [], next_cursor: null };
    if (method === 'terminal.conversation') return { available: false };
    if (method === 'project.list') return listing(params.path ?? '');
    if (method.startsWith('project.') && method !== 'project.diff') {
      const file = files[params.path];
      console.log(`${method} ${params.path} ${file ? 'ok' : 'missing'}`);
      if (!file) throw Object.assign(new Error('找不到这个文件'), { code: 'not_found' });
      const name = params.path.split('/').pop();
      if (method === 'project.read') return { name, mime_type: file.type === 'text/plain' ? 'application/octet-stream' : file.type, size: file.data.length,
        data_base64: file.data.toString('base64'), ...(file.type === 'text/plain' ? { text: file.data.toString('utf8') } : {}) };
      return { url: `https://127.0.0.1:${FILES_PORT}/files/${encodeURIComponent(params.path)}`, name, path: params.path, size: file.data.length,
        type: file.type, expires_at: new Date(Date.now() + 3600_000).toISOString() };
    }
    if (method === 'project.diff') return { root: '/Users/qa/report', working: '', staged: '', truncated: false };
    return super.dispatch(method, params);
  }
}
const broker = await createBrokerServer({ host: '127.0.0.1', port: PORT, relayId: 'qa-files', relayToken: 'qa-relay-only',
  pairingCode: 'qa-pair-only', dataFile: join(directory, 'devices.json'), logger: { error() {} } });
await broker.listen();
const config = { state_directory: join(directory, 'hub'), broker: { url: `http://127.0.0.1:${PORT}`, relay_id: 'qa-files', relay_token: 'qa-relay-only' } };
const relay = await createTmuxRelay(config, { backend: {}, createSession: ({ send, close, notify }) => new Session({}, config, send, close, notify) });
await relay.start();
await writeFile(join(CERTS, 'ready'), 'ok');
console.log(`Terminal files fixture ready on localhost:${PORT}, downloads on ${FILES_PORT}, certificate ${cert}`);
const stop = async () => { downloads.close(); await relay.close(); await broker.close(); await rm(directory, { recursive: true, force: true }); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, constants, readdir, readFile } from 'node:fs/promises';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isImageFilePath, materializeTerminalGraphic, normalizeConversationImages } from './hub/conversation-images.mjs';
import { TerminalConversationReader, summaryItems } from './hub/terminal-conversation.mjs';
import { RpcError, project } from './tmux.mjs';

/**
 * cmux TUI (`cmux-tui` and macOS cmux 2.0 `CmuxNext` bundled `cmux` CLI)
 * as a terminal source. Every operation is a public CLI call with `--json`
 * against a named session (`main` or `cmux-app*`), or without `--session`
 * for app-wide `chats` and Chief conversations.
 */
const ID = {
  workspace: /^ws_[0-9a-f]{8,64}$/,
  terminal: /^(?:term|browser|chief)_[0-9a-f]{8,64}$/,
  tab: /^tab_[0-9a-f]{8,64}$/,
};
const SESSION = /^[\w.-]{1,64}$/;
const MUX_SESSION = /^[0-9a-fA-F-]{8,128}$/;
const MAX_CAPTURE_LINES = 10_000;
// A bounded cmux 2 VT replay can be nearly 15 MiB before base64 encoding.
const MAX_STATE_JSON_BYTES = 21 * 1024 * 1024;
const GROUPS_CACHE_TTL_MS = 1500;
const CHATS_CACHE_TTL_MS = 3000;
const GRAPHICS_IDLE_TTL_MS = 30_000;
const GRAPHICS_FIRST_SNAPSHOT_MS = 250;
const GRAPHICS_MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const CHAT_INLINE_IMAGE_ROWS = 8;

function rawImageDescriptor(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  const type = typeof candidate.type === 'string' ? candidate.type.toLowerCase() : '';
  const mime = candidate.mime_type ?? candidate.media_type ?? candidate.mimeType ?? candidate.source?.media_type ?? 'image/png';
  const isImageMime = typeof mime === 'string' && mime.toLowerCase().startsWith('image/');
  for (const key of ['path', 'file_path', 'filePath']) {
    const val = candidate[key];
    if (typeof val === 'string' && isImageFilePath(val.trim())) return { path: val.trim(), ...(isImageMime ? { mime_type: mime } : {}) };
  }
  const urlVal = candidate.url ?? candidate.uri ?? candidate.image_url?.url ?? candidate.source?.url;
  if (typeof urlVal === 'string') {
    const trimmed = urlVal.trim();
    if (/^data:image\//i.test(trimmed)) return { dataUrl: trimmed };
    if (/^file:\/\//i.test(trimmed)) {
      try {
        const localPath = fileURLToPath(trimmed);
        if (isImageFilePath(localPath)) return { path: localPath, ...(isImageMime ? { mime_type: mime } : {}) };
      } catch {}
    } else if (isImageFilePath(trimmed) && (trimmed.startsWith('/') || trimmed.startsWith('~/'))) {
      return { path: trimmed, ...(isImageMime ? { mime_type: mime } : {}) };
    }
  }
  if (typeof candidate.dataUrl === 'string' && /^data:image\//i.test(candidate.dataUrl)) {
    return { dataUrl: candidate.dataUrl };
  }
  const b64 = candidate.data_base64 ?? candidate.base64 ?? candidate.source?.data
    ?? ((type === 'image' || type === 'input_image' || isImageMime) && typeof candidate.data === 'string' ? candidate.data : null);
  if (typeof b64 === 'string' && b64.trim()) {
    if (/^data:image\//i.test(b64.trim())) return { dataUrl: b64.trim() };
    return { base64: b64.replace(/\s+/g, ''), mime_type: isImageMime ? mime : 'image/png' };
  }
  return null;
}

function extractChatImages(source) {
  if (!source || typeof source !== 'object') return [];
  const raw = [];
  const direct = rawImageDescriptor(source);
  if (direct) raw.push(direct);
  for (const field of ['images', 'attachments', 'parts', 'content']) {
    const val = source[field];
    if (Array.isArray(val)) {
      for (const entry of val) {
        const desc = rawImageDescriptor(entry);
        if (desc) raw.push(desc);
      }
    } else if (val && typeof val === 'object') {
      const desc = rawImageDescriptor(val);
      if (desc) raw.push(desc);
    }
  }
  return normalizeConversationImages(raw);
}

function extractLocalImagesFromText(text, existing = []) {
  const raw = [...existing];
  if (typeof text === 'string' && text) {
    const md = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;
    let m;
    while ((m = md.exec(text)) !== null) {
      const target = (m[1] ?? m[2] ?? '').trim();
      if (/^data:image\//i.test(target)) raw.push({ dataUrl: target });
      else if (/^file:\/\//i.test(target)) {
        try { const p = fileURLToPath(target); if (isImageFilePath(p)) raw.push({ path: p }); } catch {}
      } else if ((target.startsWith('/') || target.startsWith('~/')) && isImageFilePath(target)) {
        raw.push({ path: target });
      }
    }
    const quoted = /(['"`])((?:\/|~\/)[^'"`\r\n]{1,512}?\.(?:png|jpe?g|gif|webp|heic|heif|bmp|ico|avif))\1/gi;
    while ((m = quoted.exec(text)) !== null) {
      if (isImageFilePath(m[2])) raw.push({ path: m[2] });
    }
    const bare = /(?:^|[\s(：:])((?:\/|~\/)[^\s'"`()[\]{}<>|,;，。；！？]{1,512}?\.(?:png|jpe?g|gif|webp|heic|heif|bmp|ico|avif))(?=$|[\s)'"`.,;，。；！？])/gi;
    while ((m = bare.exec(text)) !== null) {
      if (isImageFilePath(m[1])) raw.push({ path: m[1] });
    }
  }
  return normalizeConversationImages(raw);
}

function cleanChatTitle(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^From another agent\s*\([^)]*\),?\s*not the person:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function messageBody(message) {
  const direct = typeof message?.text === 'string' ? message.text.trim() : '';
  if (direct) return direct;
  if (!Array.isArray(message?.parts)) return '';
  return message.parts
    .filter((part) => typeof part?.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

function parseChiefMessages(raw) {
  const messages = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  const items = messages.flatMap((m, idx) => {
    const text = messageBody(m);
    const images = extractChatImages(m);
    if (!text && !images.length) return [];
    const seq = Number.isFinite(Number(m?.seq)) ? Number(m.seq) : idx + 1;
    const itemId = String(m?.id ?? `chief:${seq}`);
    const clientMsgId = String(m?.client_msg_id ?? '');
    const agentIdMatch = /^agent~([^~]+)~([^~]*)/.exec(clientMsgId);
    const fromHeaderMatch = /^\[from ([^\]]+)\]\s+(?:From another agent\b|\d+\s+messages from other agents\b)/i.exec(text);
    if (agentIdMatch || fromHeaderMatch) {
      const sender = (agentIdMatch?.[1] || fromHeaderMatch?.[1] || 'agent').trim();
      const cleaned = text
        .replace(/^\[from [^\]]+\]\s+From another agent\s*\([^)]*\),?\s*not the person:\s*/i, '')
        .trim() || text;
      return [{
        id: itemId,
        type: 'toolExecution',
        tool: 'Subagent',
        command: `${sender} 汇报`,
        aggregatedOutput: cleaned,
        text: cleaned,
        ...(images.length ? { images } : {}),
        status: 'completed',
        sequence: seq,
        updatedSequence: seq,
      }];
    }
    const isUser = String(m?.author ?? '').startsWith('user') || m?.author === 'me';
    return [isUser
      ? {
          id: itemId,
          type: 'userMessage',
          content: text ? [{ type: 'text', text }] : [],
          ...(images.length ? { images } : {}),
          sequence: seq,
          updatedSequence: seq,
        }
      : {
          id: itemId,
          type: 'agentMessage',
          text,
          ...(images.length ? { images } : {}),
          phase: 'final',
          sequence: seq,
          updatedSequence: seq,
        }];
  });
  return { messages, items };
}

function parseSettledView(raw, sessionId) {
  if (!raw || typeof raw !== 'object') return { items: [], active: false };
  const items = [];
  let seq = 0;
  const openerSource = raw.turnOpener?.msg?._meta?._acpmuxMessage?.message ?? raw.turnOpener?.msg ?? null;
  const openerText = String(openerSource?.text ?? '').trim();
  const openerImages = extractChatImages(openerSource);
  if (openerText || openerImages.length) {
    seq = Number.isFinite(Number(raw.turnOpener?.seq)) ? Number(raw.turnOpener.seq) : 1;
    const cleanedOpener = openerText
      ? (cleanChatTitle(openerText) === openerText ? openerText : openerText.replace(/^From another agent\s*\([^)]*\),?\s*not the person:\s*/i, ''))
      : '';
    items.push({
      id: `${sessionId}:opener:${seq}`,
      type: 'userMessage',
      content: cleanedOpener ? [{ type: 'text', text: cleanedOpener }] : [],
      ...(openerImages.length ? { images: openerImages } : {}),
      sequence: seq,
      updatedSequence: seq,
    });
  }
  const chunksBySegment = new Map();
  for (const rec of Array.isArray(raw.records) ? raw.records : []) {
    const rSeq = Number.isFinite(Number(rec?.seq)) ? Number(rec.seq) : ++seq;
    seq = Math.max(seq, rSeq);
    if (rec?.kind === 'tool_call') {
      const update = rec?.msg?.params?.update ?? {};
      const toolName = String(update.title ?? update.tool ?? update.name ?? 'tool');
      const toolImages = extractChatImages(update);
      items.push({
        id: String(update.toolCallId ?? `${sessionId}:tool:${rSeq}`),
        type: 'toolExecution',
        tool: toolName,
        command: toolName,
        text: '',
        ...(toolImages.length ? { images: toolImages } : {}),
        status: 'completed',
        sequence: rSeq,
        updatedSequence: rSeq,
      });
    } else if (rec?.kind === 'agent_message_chunk') {
      const content = rec?.msg?.params?.update?.content;
      const chunk = content?.text;
      const chunkImages = extractChatImages({ content });
      if ((typeof chunk === 'string' && chunk) || chunkImages.length) {
        const seg = String(rec?.msg?.params?._meta?.acpmux?.segment ?? 'default');
        const prev = chunksBySegment.get(seg) ?? { text: '', images: [], seq: rSeq, endSeq: rSeq };
        if (typeof chunk === 'string' && chunk) prev.text += chunk;
        if (chunkImages.length) prev.images.push(...chunkImages);
        prev.endSeq = rSeq;
        chunksBySegment.set(seg, prev);
      }
    }
  }
  for (const [seg, entry] of chunksBySegment) {
    const trimmed = entry.text.trim();
    const images = normalizeConversationImages(entry.images);
    if (trimmed || images.length) {
      items.push({
        id: `${sessionId}:msg:${seg}`,
        type: 'agentMessage',
        text: trimmed,
        ...(images.length ? { images } : {}),
        phase: 'final',
        sequence: entry.seq,
        updatedSequence: entry.endSeq,
      });
    }
  }
  items.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  const active = /^(?:running|working)$/i.test(String(raw.status ?? ''));
  return { items, active };
}

function buildCmuxEnv({ bundleId, bundledTag, appSocket }) {
  if (!bundleId && !bundledTag && !appSocket) return undefined;
  const env = { ...process.env };
  delete env.CMUX_WORKSPACE_ID;
  delete env.CMUX_SURFACE_ID;
  delete env.CMUX_TUI_WORKSPACE_ID;
  delete env.CMUX_TUI_TERMINAL_ID;
  delete env.CMUX_TUI_SOCKET;
  delete env.CMUX_CHIEF_HOME;
  delete env.CMUX_SOCKET_CAPABILITY;
  delete env.CMUX_SOCKET_PATH;
  delete env.CMUX_SOCKET;
  delete env.ACPMUX_SESSION_ID;
  if (bundleId) env.CMUX_BUNDLE_ID = bundleId;
  if (bundledTag) env.CMUX_TAG = bundledTag;
  else delete env.CMUX_TAG;
  if (appSocket) env.CMUX_SOCKET_PATH = appSocket;
  return env;
}

/** Sends one newline-delimited JSON-RPC call to cmux 2.0's local app control socket. */
export function callCmuxControlSocket(socketPath, method, params = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (typeof socketPath !== 'string' || !socketPath) {
      reject(new RpcError('backend_unavailable', '未配置 cmux 控制套接字'));
      return;
    }
    const id = randomUUID();
    const socket = net.createConnection(socketPath);
    let settled = false, buffer = '';
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new RpcError('timeout', 'cmux 控制套接字响应超时')), timeoutMs);
    socket.on('error', (error) => finish(new RpcError('backend_unavailable', `无法连接 cmux 控制套接字：${error.code ?? error.message}`)));
    socket.on('connect', () => {
      socket.write(JSON.stringify({ id, method, params }) + '\n');
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let frame;
        try { frame = JSON.parse(line); } catch { continue; }
        if (frame.id !== undefined && String(frame.id) !== id) continue;
        if (frame.ok === false || frame.error) {
          const err = frame.error ?? {};
          finish(new RpcError(err.code ?? 'backend_error', err.message ?? 'cmux 控制调用失败'));
          return;
        }
        finish(null, frame.result ?? frame.value ?? frame);
        return;
      }
    });
    socket.on('close', () => finish(new RpcError('backend_unavailable', 'cmux 控制套接字已断开')));
  });
}

/** Runs the CLI and keeps stdout on failure: JSON-mode errors are written there. */
export function invoke(command, args, input, limit = 16 * 1024 * 1024, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(options?.env ? { env: options.env } : {}),
    });
    const output = [], errors = [];
    let size = 0, failure;
    const timer = setTimeout(() => { failure = new RpcError('timeout', '电脑上的命令执行超时'); child.kill(); }, 15_000);
    child.on('error', (error) => { clearTimeout(timer); reject(new RpcError('backend_unavailable', `无法启动 cmux：${error.code ?? error.message}`)); });
    child.stdout.on('data', (chunk) => { size += chunk.length; if (size > limit) { failure = new RpcError('too_large', '输出过大，请在电脑上查看'); child.kill(); } else output.push(chunk); });
    child.stderr.on('data', (chunk) => { if (errors.length < 16) errors.push(chunk); });
    child.stdin.on('error', () => {});
    child.on('close', (code) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else resolve({ code, stdout: Buffer.concat(output).toString(), stderr: Buffer.concat(errors).toString() });
    });
    child.stdin.end(input);
  });
}

/** Panecast key names (`ctrl-c`, `pgup`, `shift-tab`) and cmux's own (`ctrl+c`, `page_up`) as cmux key chords, or literal text. */
export function cmuxKey(value) {
  if (typeof value !== 'string' || !value || value.length > 64) throw new RpcError('invalid_key', '无效按键');
  let rest = value, modifiers = [];
  for (let match; (match = /^(ctrl|alt|shift)[-+](?=.)/i.exec(rest));) { modifiers.push(match[1].toLowerCase()); rest = rest.slice(match[0].length); }
  const named = { enter: 'enter', return: 'enter', tab: 'tab', escape: 'escape', esc: 'escape', up: 'up', down: 'down', left: 'left', right: 'right',
    home: 'home', end: 'end', pgup: 'pageup', pgdn: 'pagedown', pageup: 'pageup', pagedown: 'pagedown', page_up: 'pageup', page_down: 'pagedown',
    backspace: 'backspace', delete: 'delete', space: 'space' };
  const lower = rest.toLowerCase();
  const key = named[lower] ?? (/^f(?:[1-9]|1[0-2])$/.test(lower) ? lower : /^[a-z0-9]$/i.test(rest) ? rest.toLowerCase() : null);
  if (key) return { chord: [...new Set(modifiers), key].join('+') };
  // cmux names letters and digits; other characters without modifiers are typed as text.
  if (!modifiers.length && /^[\x20-\x7e]$/.test(rest)) return { text: rest };
  throw new RpcError('invalid_key', 'cmux 不支持这个组合键');
}

/** cmux 2's state is a self-contained VT replay. Only expose the DEC modes
 * needed to choose between shell scrollback and a full-screen program. */
function scrollMode(state) {
  const { cols: columns, rows, state_base64: encoded } = state ?? {};
  if (!Number.isInteger(columns) || columns < 1 || !Number.isInteger(rows) || rows < 1 || !encoded || typeof encoded !== 'string') {
    throw new RpcError('backend_error', '无法读取终端滚动模式');
  }
  const vt = Buffer.from(encoded, 'base64').toString('latin1');
  let alternate = false;
  const mouse = new Set();
  for (const [, params, op] of vt.matchAll(/\x1b\[\?([0-9;]+)([hl])/g)) {
    for (const code of params.split(';').map(Number)) {
      if (code === 47 || code === 1047 || code === 1049) alternate = op === 'h';
      if (code === 1000 || code === 1002 || code === 1003) {
        if (op === 'h') mouse.add(code);
        else mouse.delete(code);
      }
    }
  }
  const modes = [...mouse].map(code => ({ ansi: false, code, on: true }));
  return { columns, rows, active_screen: alternate ? 'alternate' : 'primary', modes };
}

export class CmuxTuiBackend {
  constructor({
    binary,
    session = 'main',
    cmuxVersion = null,
    bundleId = null,
    bundledTag = null,
    appSocket = null,
    home = homedir(),
    styledHistory = undefined,
    graphicsAttach = undefined,
    execute = invoke,
    spawnAttach = spawn,
    controlCall = callCmuxControlSocket,
  } = {}) {
    if (typeof binary !== 'string' || !isAbsolute(binary)) throw new Error('cmux TUI needs an absolute binary path');
    if (!SESSION.test(session)) throw new Error('invalid cmux session name');
    Object.assign(this, { binary, session, cmuxVersion, bundleId, bundledTag, appSocket, home, execute, spawnAttach, controlCall });
    this.childEnv = buildCmuxEnv({ bundleId, bundledTag, appSocket });
    this.useStyledHistory = styledHistory ?? (Number(cmuxVersion) >= 2);
    this.useGraphicsAttach = graphicsAttach ?? (Number(cmuxVersion) >= 2 && (spawnAttach !== spawn || execute === invoke));
    this.styledHistorySupported = undefined;
    this.groupsUnsupported = false;
    this.groupsCache = null;
    this.chatsCache = null;
    this.chiefChatsCache = null;
    this.conversationReader = null;
    this.screens = new Map();
    this.viewportLeases = new Map();
    this.graphicsWatchers = new Map();
  }

  parseCliOutcome(code, stdout, stderr) {
    let value;
    try { value = stdout.trim() ? JSON.parse(stdout) : null; } catch { value = null; }
    if (code === 0) return value?.value !== undefined && value?.generation ? value.value : value;
    let errObj = value;
    if (!errObj && stderr.trim().startsWith('{')) {
      try { errObj = JSON.parse(stderr.trim()); } catch { errObj = null; }
    }
    if (errObj?.code === 'not_found' || /not[_ ]found/i.test(errObj?.code ?? '')) {
      throw new RpcError('not_found', '这个终端已经关闭');
    }
    // Exit 3: the session owner is not running (or not reachable).
    if (code === 3) {
      const label = Number(this.cmuxVersion) >= 2 ? 'cmux' : 'cmux DR2';
      throw new RpcError('backend_unavailable', `${label} 没有运行，请在电脑上打开 ${label}`);
    }
    throw new RpcError('backend_error', errObj?.message ?? (stderr.trim() || 'cmux 命令失败'));
  }

  async cli(args, input, limit) {
    const { code, stdout, stderr } = this.childEnv
      ? await this.execute(this.binary, ['--session', this.session, ...args, '--json'], input, limit, { env: this.childEnv })
      : await this.execute(this.binary, ['--session', this.session, ...args, '--json'], input, limit);
    return this.parseCliOutcome(code, stdout, stderr);
  }

  /**
   * Runs a `cmux` command without `--session`: `cmux chats` forbids global
   * options before `chats`, and `cmux chat --to chief` discovers the app's
   * Chief daemon via `CMUX_BUNDLE_ID` rather than the workspace TUI session.
   */
  async appCli(args, input) {
    const { code, stdout, stderr } = this.childEnv
      ? await this.execute(this.binary, [...args, '--json'], input, undefined, { env: this.childEnv })
      : await this.execute(this.binary, [...args, '--json'], input);
    return this.parseCliOutcome(code, stdout, stderr);
  }

  acpmuxRoots() {
    const roots = [];
    if (this.bundleId) {
      roots.push({ dir: join(this.home, '.acpmux', 'builds', this.bundleId), chiefManaged: false });
      roots.push({ dir: join(this.home, '.cmux', 'chief', this.bundleId, 'acpmux'), chiefManaged: true });
    }
    roots.push({ dir: join(this.home, '.acpmux'), chiefManaged: false });
    roots.push({ dir: join(this.home, '.cmux', 'chief', 'default', 'acpmux'), chiefManaged: true });
    return roots;
  }

  async resolveAcpmuxSession(muxSessionId) {
    if (typeof muxSessionId !== 'string' || !MUX_SESSION.test(muxSessionId)) return null;
    for (const root of this.acpmuxRoots()) {
      try {
        const raw = JSON.parse(await readFile(join(root.dir, 'sessions', muxSessionId, 'session.json'), 'utf8'));
        return {
          agentSessionId: typeof raw?.agentSessionId === 'string' && raw.agentSessionId ? raw.agentSessionId : null,
          name: typeof raw?.name === 'string' && raw.name.trim() ? raw.name.trim() : null,
          title: cleanChatTitle(raw?.title || ''),
          cwd: typeof raw?.cwd === 'string' && raw.cwd ? raw.cwd : null,
          harness: typeof raw?.harness === 'string' && raw.harness ? raw.harness.toLowerCase() : null,
          status: typeof raw?.status === 'string' ? raw.status : null,
          acpmuxHome: root.dir,
          chiefManaged: root.chiefManaged,
        };
      } catch {}
    }
    return null;
  }

  async chiefRunning() {
    const chiefDirs = this.bundleId
      ? [join(this.home, '.cmux', 'chief', this.bundleId, 'acpmux')]
      : [join(this.home, '.cmux', 'chief', 'default', 'acpmux')];
    for (const dir of chiefDirs) {
      try {
        const entries = await readdir(join(dir, 'sessions'));
        for (const entry of entries.slice(0, 32)) {
          try {
            const raw = JSON.parse(await readFile(join(dir, 'sessions', entry, 'session.json'), 'utf8'));
            if ((raw?.harness === 'chief' || raw?.name === 'chief') && /^(?:running|working)$/i.test(String(raw?.status ?? ''))) {
              return true;
            }
          } catch {}
        }
      } catch {}
    }
    return false;
  }

  async chiefConversations() {
    if (!(Number(this.cmuxVersion) >= 2)) return [];
    const now = Date.now();
    if (this.chiefChatsCache && now - this.chiefChatsCache.at < CHATS_CACHE_TTL_MS) return this.chiefChatsCache.value;
    let list = [];
    try {
      const raw = await this.appCli(['chat', 'list']);
      const items = Array.isArray(raw) ? raw : Array.isArray(raw?.conversations) ? raw.conversations : [];
      list = items
        .filter((c) => c && typeof c.id === 'string' && c.id)
        .map((c) => ({
          id: c.id,
          title: cleanChatTitle(c.title || ''),
          chief: typeof c.chief === 'string' ? c.chief : null,
          isDefault: c.default === true,
        }));
    } catch {}
    this.chiefChatsCache = { at: now, value: list };
    return list;
  }

  async acpmuxSend(acpmuxHome, sessionId, text) {
    if (!acpmuxHome || !MUX_SESSION.test(String(sessionId ?? ''))) {
      throw new RpcError('not_found', '找不到对应的智能体会话');
    }
    const candidate = join(dirname(this.binary), process.platform === 'win32' ? 'acpmux.exe' : 'acpmux');
    let acpmuxBinary = candidate;
    try { await access(candidate, process.platform === 'win32' ? constants.F_OK : constants.X_OK); }
    catch { acpmuxBinary = null; }
    const env = { ...(this.childEnv ?? process.env), ACPMUX_HOME: acpmuxHome, ACPMUX_SOCKET: join(acpmuxHome, 'acpmux.sock') };
    delete env.CMUX_BUNDLE_ID;
    delete env.CMUX_TAG;
    delete env.CMUX_SOCKET_PATH;
    const args = acpmuxBinary
      ? ['send', '--no-wait', sessionId, '-', '--json']
      : ['acp', 'send', '--no-wait', sessionId, '-', '--json'];
    const { code, stdout, stderr } = await this.execute(acpmuxBinary ?? this.binary, args, text, undefined, { env });
    return this.parseCliOutcome(code, stdout, stderr);
  }

  workspace(id) { if (typeof id !== 'string' || !ID.workspace.test(id)) throw new RpcError('invalid_params', '无效工作区'); return id; }
  terminal(id) { if (typeof id !== 'string' || !ID.terminal.test(id)) throw new RpcError('invalid_params', '无效终端'); return id; }

  async snapshot() {
    try { return await this.cli(['session', 'current', 'snapshot']); }
    catch (error) { if (error.code === 'backend_unavailable') return null; throw error; }
  }

  async personalGroups(snapshot) {
    const inlineGroups = snapshot?.workspace_groups ?? snapshot?.groups;
    const inlinePlacements = snapshot?.workspace_placements ?? snapshot?.placements;
    if (Array.isArray(inlineGroups) || Array.isArray(inlinePlacements)) {
      return {
        groups: Array.isArray(inlineGroups) ? inlineGroups : [],
        placements: Array.isArray(inlinePlacements) ? inlinePlacements : [],
      };
    }
    if (!(Number(this.cmuxVersion) >= 2) || this.groupsUnsupported || !(snapshot?.workspaces?.length > 0)) {
      return { groups: [], placements: [] };
    }
    const now = Date.now();
    if (this.groupsCache && now - this.groupsCache.at < GROUPS_CACHE_TTL_MS) return this.groupsCache.value;
    try {
      const [rawGroups, rawPlacements] = await Promise.all([
        this.cli(['workspace', 'group', 'list']),
        this.cli(['workspace', 'placement', 'list']).catch(() => []),
      ]);
      const groups = Array.isArray(rawGroups) ? rawGroups : Array.isArray(rawGroups?.groups) ? rawGroups.groups : [];
      const placements = Array.isArray(rawPlacements) ? rawPlacements : Array.isArray(rawPlacements?.placements) ? rawPlacements.placements : [];
      const value = { groups, placements };
      this.groupsCache = { at: now, value };
      return value;
    } catch {
      this.groupsUnsupported = true;
      return { groups: [], placements: [] };
    }
  }

  async workspaces() {
    const snapshot = await this.snapshot();
    if (!snapshot?.workspaces?.length) return [];
    const { groups, placements } = await this.personalGroups(snapshot);
    const groupById = new Map();
    for (const g of groups) {
      if (g && typeof g.id === 'string' && g.id) {
        groupById.set(g.id, {
          id: g.id,
          title: String(g.name ?? g.title ?? '').trim() || g.id,
          color: typeof g.color === 'string' && g.color.trim() ? g.color.trim() : null,
          collapsed: typeof g.collapsed === 'boolean' ? g.collapsed : false,
        });
      }
    }
    const placementByWs = new Map();
    for (const p of placements) {
      const wsId = p?.workspace_id ?? p?.workspace;
      if (typeof wsId === 'string' && wsId) placementByWs.set(wsId, p);
    }
    return (snapshot.workspaces ?? []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((w, index) => {
      const placement = placementByWs.get(w.id);
      const rawGroupId = w.group_id ?? w.group ?? w.extra?.group_id ?? placement?.group_id ?? placement?.group ?? null;
      const groupId = typeof rawGroupId === 'string' && rawGroupId.trim() ? rawGroupId.trim() : null;
      const group = groupId ? groupById.get(groupId) : null;
      const pinned = w.pinned === true || w.extra?.pinned === true || placement?.pinned === true;
      return {
        id: w.id,
        ref: w.id,
        title: w.extra?.title || w.name || `工作区 ${index + 1}`,
        index,
        selected: Boolean(w.focused),
        ...(pinned ? { pinned: true } : {}),
        ...(groupId ? {
          group_id: groupId,
          group_title: group?.title || String(w.group_title ?? w.group_name ?? groupId),
          ...(group?.color || w.group_color ? { group_color: String(group?.color ?? w.group_color) } : {}),
          ...(typeof (group?.collapsed ?? w.group_collapsed) === 'boolean'
            ? { group_collapsed: Boolean(group?.collapsed ?? w.group_collapsed) }
            : {}),
        } : {}),
      };
    });
  }

  async chatsBySession() {
    if (!(Number(this.cmuxVersion) >= 2)) return new Map();
    const now = Date.now();
    if (this.chatsCache && now - this.chatsCache.at < CHATS_CACHE_TTL_MS) return this.chatsCache.value;
    const map = new Map();
    try {
      const raw = await this.appCli(['chats', 'list']);
      const chats = Array.isArray(raw) ? raw : Array.isArray(raw?.chats) ? raw.chats : [];
      for (const chat of chats) {
        if (chat && typeof chat.sessionId === 'string' && chat.sessionId) {
          map.set(chat.sessionId, {
            title: cleanChatTitle(chat.displayName || chat.title || ''),
            cwd: typeof chat.cwd === 'string' && chat.cwd ? chat.cwd : null,
            harness: typeof chat.harness === 'string' ? chat.harness.toLowerCase() : null,
          });
        }
      }
    } catch {}
    this.chatsCache = { at: now, value: map };
    return map;
  }

  /** Terminals, cmux 2.0 native Agent/Chief chats, and local file preview tabs of one workspace. */
  async surfaces(workspaceId) {
    this.workspace(workspaceId);
    const snapshot = await this.snapshot();
    if (!snapshot?.workspaces?.some((w) => w.id === workspaceId)) throw new RpcError('not_found', '这个工作区已经关闭');
    const byIndex = (a, b) => (a.index ?? 0) - (b.index ?? 0);
    const terminals = new Map((snapshot.terminals ?? []).map((t) => [t.id, t]));
    const browsers = new Map((snapshot.browsers ?? []).map((b) => [b.id, b]));
    const wsScreens = (snapshot.screens ?? []).filter((s) => s.workspace_id === workspaceId).sort(byIndex);
    const wsPaneIds = new Set(
      (snapshot.panes ?? []).filter((p) => wsScreens.some((s) => s.id === p.screen_id)).map((p) => p.id),
    );
    const wsTabs = (snapshot.tabs ?? []).filter((t) => wsPaneIds.has(t.pane_id));
    const hasAgentTabs = Number(this.cmuxVersion) >= 2
      && wsTabs.some((t) => t?.content_kind === 'conversation' && (t.extra?.agent ?? t.extra?.conversation?.agent_session)?.session);
    const hasHomeDock = Number(this.cmuxVersion) >= 2
      && wsTabs.some((t) => t?.content_kind === 'conversation' && t.extra?.conversation?.page === 'home-dock');
    const [chats, chiefList] = await Promise.all([
      hasAgentTabs ? this.chatsBySession() : Promise.resolve(new Map()),
      hasHomeDock ? this.chiefConversations() : Promise.resolve([]),
    ]);
    const agentByTerminal = new Map();
    for (const agent of snapshot.agents ?? []) {
      const termId = agent?.terminal_id;
      const kind = String(agent?.extra?.agent ?? agent?.kind ?? '').toLowerCase();
      const sessionId = agent?.extra?.agent_session_id ?? agent?.session_id;
      if (typeof termId === 'string' && kind && typeof sessionId === 'string' && sessionId) {
        agentByTerminal.set(termId, { kind, checkpoint_id: sessionId, execution_location: 'local' });
      }
    }
    const surfaces = [];
    for (const screen of wsScreens) {
      for (const pane of (snapshot.panes ?? []).filter((p) => p.screen_id === screen.id)) {
        for (const tab of (snapshot.tabs ?? []).filter((t) => t.pane_id === pane.id).sort(byIndex)) {
          if (tab.content_kind === 'terminal') {
            const terminal = terminals.get(tab.content_id);
            if (!terminal) continue;
            const binding = agentByTerminal.get(terminal.id);
            surfaces.push({
              id: terminal.id,
              ref: terminal.id,
              pane_id: pane.id,
              ...(typeof tab.id === 'string' ? { tab_id: tab.id } : {}),
              workspace_id: workspaceId,
              index: surfaces.length,
              type: 'terminal',
              title: tab.name || terminal.title || screen.name || `终端 ${surfaces.length + 1}`,
              focused: Boolean(screen.focused && pane.focused && tab.focused),
              selected_in_pane: Boolean(tab.focused),
              cols: terminal.cols,
              height: terminal.rows,
              cursor: { x: 0, y: 0 },
              cwd: terminal.cwd,
              ...(binding ? { resume_binding: binding } : {}),
            });
            continue;
          }

          if (Number(this.cmuxVersion) >= 2 && tab.content_kind === 'conversation' && typeof tab.content_id === 'string' && ID.terminal.test(tab.content_id)) {
            const agentSession = tab.extra?.agent ?? tab.extra?.conversation?.agent_session;
            const page = tab.extra?.conversation?.page;
            if (page && page !== 'home-dock' && !agentSession?.session) continue;
            if (typeof agentSession?.session === 'string' && agentSession.session) {
              const resolved = await this.resolveAcpmuxSession(agentSession.session);
              const rawHarness = String(agentSession.harness || resolved?.harness || 'codex').toLowerCase();
              const kind = rawHarness.startsWith('claude') ? 'claude' : rawHarness.startsWith('antigravity') ? 'antigravity' : 'codex';
              const checkpointId = resolved?.agentSessionId || agentSession.session;
              const meta = chats.get(checkpointId) ?? chats.get(agentSession.session);
              const fallbackLabel = kind === 'claude' ? 'Claude 对话' : kind === 'antigravity' ? 'Antigravity 对话' : 'Codex 对话';
              const cwd = resolved?.cwd || meta?.cwd || null;
              surfaces.push({
                id: tab.content_id,
                ref: tab.content_id,
                pane_id: pane.id,
                ...(typeof tab.id === 'string' ? { tab_id: tab.id } : {}),
                workspace_id: workspaceId,
                index: surfaces.length,
                type: 'terminal',
                cmux_chat: {
                  kind: 'agent',
                  harness: kind,
                  session_id: agentSession.session,
                  ...(resolved?.agentSessionId ? { agent_session_id: resolved.agentSessionId } : {}),
                  ...(resolved?.acpmuxHome ? { acpmux_home: resolved.acpmuxHome } : {}),
                  ...(resolved?.chiefManaged ? { chief_managed: true } : {}),
                },
                title: tab.name || resolved?.title || meta?.title || resolved?.name || `${fallbackLabel} ${surfaces.length + 1}`,
                focused: Boolean(screen.focused && pane.focused && tab.focused),
                selected_in_pane: Boolean(tab.focused),
                cols: 100,
                height: 32,
                cursor: { x: 0, y: 0 },
                ...(cwd ? { cwd } : {}),
                resume_binding: { kind, checkpoint_id: checkpointId, execution_location: 'local' },
              });
            } else if (page === 'home-dock') {
              const primary = chiefList.find((c) => c.isDefault) ?? chiefList[0] ?? null;
              const primaryTitle = tab.name
                || (primary?.title && primary.title !== 'Chief' ? `Chief 总管 · ${primary.title}` : 'Chief 总管');
              surfaces.push({
                id: tab.content_id,
                ref: tab.content_id,
                pane_id: pane.id,
                ...(typeof tab.id === 'string' ? { tab_id: tab.id } : {}),
                workspace_id: workspaceId,
                index: surfaces.length,
                type: 'terminal',
                cmux_chat: { kind: 'chief', target: 'chief' },
                title: primaryTitle,
                focused: Boolean(screen.focused && pane.focused && tab.focused),
                selected_in_pane: Boolean(tab.focused),
                cols: 100,
                height: 32,
                cursor: { x: 0, y: 0 },
                cwd: this.home,
              });
              for (const extraConv of chiefList) {
                if (extraConv === primary) continue;
                const syntheticId = `chief_${createHash('sha256').update(extraConv.id).digest('hex').slice(0, 32)}`;
                surfaces.push({
                  id: syntheticId,
                  ref: syntheticId,
                  pane_id: pane.id,
                  workspace_id: workspaceId,
                  index: surfaces.length,
                  type: 'terminal',
                  cmux_chat: { kind: 'chief', target: extraConv.id },
                  title: extraConv.title || extraConv.chief || 'Chief 对话',
                  focused: false,
                  selected_in_pane: false,
                  cols: 100,
                  height: 32,
                  cursor: { x: 0, y: 0 },
                  cwd: this.home,
                });
              }
            }
            continue;
          }

          if (Number(this.cmuxVersion) >= 2 && tab.content_kind === 'browser' && typeof tab.content_id === 'string') {
            const browser = browsers.get(tab.content_id);
            if (typeof browser?.url === 'string' && browser.url.startsWith('file://')) {
              let filePath = null;
              try { filePath = fileURLToPath(browser.url); } catch {}
              if (filePath && filePath.startsWith('/')) {
                const isMarkdown = /\.(md|markdown)$/i.test(filePath);
                surfaces.push({
                  id: browser.id,
                  ref: browser.id,
                  pane_id: pane.id,
                  ...(typeof tab.id === 'string' ? { tab_id: tab.id } : {}),
                  workspace_id: workspaceId,
                  index: surfaces.length,
                  type: isMarkdown ? 'markdown' : 'filepreview',
                  file_path: filePath,
                  title: tab.name || browser.title || basename(filePath),
                  focused: Boolean(screen.focused && pane.focused && tab.focused),
                  selected_in_pane: Boolean(tab.focused),
                });
              }
            }
          }
        }
      }
    }
    return surfaces;
  }

  async surface(params) {
    this.terminal(params.surface_id);
    const found = (await this.surfaces(params.workspace_id)).find((s) => s.id === params.surface_id);
    if (!found) throw new RpcError('not_found', '这个终端已经关闭');
    return found;
  }

  async chatConversation(params) {
    const surface = await this.surface(params);
    const chat = surface.cmux_chat;
    if (!chat) return { available: false, provider: 'terminal', conversation_id: null, items: [], next_cursor: null };
    if (chat.kind === 'chief') {
      const limit = Math.min(500, Math.max(80, Number.isFinite(Number(params?.limit)) ? Math.floor(Number(params.limit)) : 200));
      const [raw, active] = await Promise.all([
        this.appCli(['chat', 'read', '--to', chat.target || 'chief', '--last', String(limit)]).catch(() => []),
        this.chiefRunning(),
      ]);
      const { messages, items } = parseChiefMessages(raw);
      const convId = String(messages[0]?.conversation ?? (chat.target && chat.target !== 'chief' ? chat.target : 'cmux-chief'));
      const headSequence = items.at(-1)?.sequence ?? 0;
      const revision = createHash('sha256').update(JSON.stringify([convId, active, items])).digest('hex').slice(0, 24);
      if (params?.revision && params.revision === revision) {
        return {
          available: true,
          provider: 'codex',
          name: 'Chief',
          conversation_id: convId,
          generation: '1',
          revision,
          unchanged: true,
          active,
          head_sequence: headSequence,
          next_cursor: null,
          ...(params?.summary === true ? { summary: true } : {}),
        };
      }
      return {
        available: true,
        provider: 'codex',
        name: 'Chief',
        conversation_id: convId,
        generation: '1',
        revision,
        active,
        head_sequence: headSequence,
        items: params?.summary === true ? summaryItems(items) : items,
        next_cursor: null,
        ...(params?.summary === true ? { summary: true } : {}),
      };
    }

    this.conversationReader ??= new TerminalConversationReader({ home: this.home });
    const local = await this.conversationReader.read(
      { kind: chat.harness || 'codex', checkpoint_id: chat.agent_session_id || chat.session_id, execution_location: 'local' },
      params,
    ).catch(() => ({ available: false }));
    if (local?.available) return local;

    const raw = await this.cli(['chat', 'read', chat.session_id, '--limit', '120']).catch(() => null);
    const rawItems = Array.isArray(raw?.items) ? raw.items : [];
    let items = rawItems.flatMap((entry, idx) => {
      const seq = Number.isFinite(Number(entry?.id)) ? Number(entry.id) : idx + 1;
      const itemId = `${chat.session_id}:${seq}`;
      const role = String(entry?.role ?? '');
      const text = String(entry?.text ?? '').trim();
      const images = extractChatImages(entry);
      if (role === 'user' && (text || images.length)) {
        return [{
          id: itemId,
          type: 'userMessage',
          content: text ? [{ type: 'text', text }] : [],
          ...(images.length ? { images } : {}),
          sequence: seq,
          updatedSequence: seq,
        }];
      }
      if (role === 'assistant' && (text || images.length)) {
        return [{
          id: itemId,
          type: 'agentMessage',
          text,
          ...(images.length ? { images } : {}),
          phase: 'final',
          sequence: seq,
          updatedSequence: seq,
        }];
      }
      if (role === 'tool' && entry?.tool) {
        const status = /progress|running/i.test(String(entry.tool.status ?? '')) ? 'inProgress' : /fail|error/i.test(String(entry.tool.status ?? '')) ? 'failed' : 'completed';
        const toolImages = images.length ? images : extractChatImages(entry.tool);
        return [{
          id: String(entry.tool.id ?? itemId),
          type: entry.tool.kind === 'execute' ? 'commandExecution' : 'toolExecution',
          tool: String(entry.tool.kind ?? 'tool'),
          command: text || String(entry.tool.kind ?? 'tool'),
          text,
          ...(toolImages.length ? { images: toolImages } : {}),
          status,
          sequence: seq,
          updatedSequence: seq,
        }];
      }
      return [];
    });
    let active = items.some((i) => i.status === 'inProgress');
    if (!items.length && chat.acpmux_home) {
      try {
        const settled = JSON.parse(await readFile(join(chat.acpmux_home, 'sessions', chat.session_id, 'settled-view.json'), 'utf8'));
        const parsed = parseSettledView(settled, chat.session_id);
        items = parsed.items;
        active = parsed.active;
      } catch {}
    }
    const agentName = chat.harness === 'claude' ? 'Claude' : chat.harness === 'antigravity' ? 'Antigravity' : 'Codex';
    const headSequence = items.at(-1)?.sequence ?? 0;
    const revision = createHash('sha256').update(JSON.stringify([chat.session_id, active, items])).digest('hex').slice(0, 24);
    if (params?.revision && params.revision === revision) {
      return {
        available: true,
        provider: chat.harness || 'codex',
        name: agentName,
        conversation_id: chat.session_id,
        generation: '1',
        revision,
        unchanged: true,
        active,
        head_sequence: headSequence,
        next_cursor: null,
        ...(params?.summary === true ? { summary: true } : {}),
      };
    }
    return {
      available: true,
      provider: chat.harness || 'codex',
      name: agentName,
      conversation_id: chat.session_id,
      generation: '1',
      revision,
      active,
      head_sequence: headSequence,
      items: params?.summary === true ? summaryItems(items) : items,
      next_cursor: null,
      ...(params?.summary === true ? { summary: true } : {}),
    };
  }

  releaseGraphicsWatcher(id) {
    const watcher = this.graphicsWatchers.get(id);
    if (!watcher) return;
    this.graphicsWatchers.delete(id);
    watcher.closed = true;
    if (watcher.readyTimer) clearTimeout(watcher.readyTimer);
    watcher.resolveReady?.();
    try { watcher.child?.kill('SIGTERM'); } catch {}
  }

  reapIdleGraphicsWatchers(now = Date.now()) {
    for (const [id, watcher] of this.graphicsWatchers) {
      if (watcher.closed || now - watcher.lastAccessAt > GRAPHICS_IDLE_TTL_MS) {
        this.releaseGraphicsWatcher(id);
      }
    }
  }

  consumeGraphicsStreamFrame(watcher, line) {
    if (!line) return;
    let parsed;
    try { parsed = JSON.parse(line); } catch { return; }
    const item = parsed?.item;
    if (!item || (item.kind !== 'snapshot' && item.kind !== 'patch')) return;
    const render = item.render;
    if (!render || typeof render !== 'object') return;
    if (Number.isInteger(render.scrollback_rows) && render.scrollback_rows >= 0) {
      watcher.scrollbackRows = render.scrollback_rows;
    }
    if (render.size && Number.isInteger(render.size.rows) && render.size.rows > 0) {
      watcher.sizeRows = render.size.rows;
    }
    if (render.size && Number.isInteger(render.size.cols) && render.size.cols > 0) {
      watcher.sizeCols = render.size.cols;
    }
    if ((item.kind === 'snapshot' || render.full_reset === true) && !render.graphics) {
      watcher.images.clear();
      watcher.placements = [];
    }
    if (render.graphics && typeof render.graphics === 'object') {
      if (item.kind === 'snapshot') watcher.images.clear();
      for (const removedId of render.graphics.removed_image_ids ?? []) {
        watcher.images.delete(Number(removedId));
      }
      for (const img of render.graphics.images ?? []) {
        const imgId = Number(img?.id);
        if (!Number.isFinite(imgId)) continue;
        const materialized = materializeTerminalGraphic(img);
        if (materialized) watcher.images.set(imgId, materialized);
      }
      if (Array.isArray(render.graphics.placements)) {
        watcher.placements = render.graphics.placements;
      }
    }
    if (!watcher.ready) {
      watcher.ready = true;
      if (watcher.readyTimer) { clearTimeout(watcher.readyTimer); watcher.readyTimer = null; }
      watcher.resolveReady?.();
    }
  }

  async ensureGraphicsWatcher(id) {
    if (!this.useGraphicsAttach || !id.startsWith('term_')) return null;
    const now = Date.now();
    this.reapIdleGraphicsWatchers(now);
    const existing = this.graphicsWatchers.get(id);
    if (existing && !existing.closed && (existing.child?.exitCode === null || existing.child?.exitCode === undefined)) {
      existing.lastAccessAt = now;
      if (!existing.ready && existing.readyPromise) await existing.readyPromise;
      return existing;
    }
    this.releaseGraphicsWatcher(id);
    let child;
    try {
      child = this.spawnAttach(
        this.binary,
        ['--session', this.session, 'terminal', id, 'attach', '--read-only', '--jsonl'],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, ...(this.childEnv ? { env: this.childEnv } : {}) },
      );
    } catch {
      return null;
    }
    let resolveReady;
    const watcher = {
      id,
      child,
      buffer: '',
      images: new Map(),
      placements: [],
      scrollbackRows: null,
      sizeRows: null,
      sizeCols: null,
      ready: false,
      readyTimer: null,
      readyPromise: null,
      resolveReady: null,
      lastAccessAt: now,
      closed: false,
    };
    if (!child?.stdout?.on) {
      watcher.ready = true;
      this.graphicsWatchers.set(id, watcher);
      return watcher;
    }
    watcher.readyPromise = new Promise((resolve) => {
      resolveReady = resolve;
      watcher.readyTimer = setTimeout(() => {
        watcher.readyTimer = null;
        resolve();
      }, GRAPHICS_FIRST_SNAPSHOT_MS);
      watcher.readyTimer.unref?.();
    });
    watcher.resolveReady = resolveReady;
    child.stdout.on('data', (chunk) => {
      if (watcher.closed) return;
      watcher.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (watcher.buffer.length > GRAPHICS_MAX_BUFFER_BYTES) {
        watcher.buffer = '';
        return;
      }
      let newline;
      while ((newline = watcher.buffer.indexOf('\n')) >= 0) {
        const line = watcher.buffer.slice(0, newline).trim();
        watcher.buffer = watcher.buffer.slice(newline + 1);
        this.consumeGraphicsStreamFrame(watcher, line);
      }
    });
    const cleanup = () => {
      if (this.graphicsWatchers.get(id) === watcher) this.releaseGraphicsWatcher(id);
      else {
        watcher.closed = true;
        if (watcher.readyTimer) { clearTimeout(watcher.readyTimer); watcher.readyTimer = null; }
        watcher.resolveReady?.();
      }
    };
    child.on?.('error', cleanup);
    child.on?.('exit', cleanup);
    child.on?.('close', cleanup);
    this.graphicsWatchers.set(id, watcher);
    await watcher.readyPromise;
    return watcher;
  }

  computeTerminalInlineImages(watcher, rowsCount, visibleHeight) {
    if (!watcher || !watcher.placements.length || rowsCount <= 0) return [];
    const totalBufferRows = Number.isInteger(watcher.scrollbackRows)
      ? watcher.scrollbackRows + (watcher.sizeRows || visibleHeight)
      : null;
    const out = [];
    for (let idx = 0; idx < watcher.placements.length && out.length < 24; idx++) {
      const p = watcher.placements[idx];
      if (!p || typeof p !== 'object') continue;
      const image = watcher.images.get(Number(p.image_id));
      if (!image?.path) continue;
      const spanRows = Math.max(1, Math.min(200, Number(p.grid_rows ?? p.rows) || 1));
      const spanCols = Math.max(1, Math.min(500, Number(p.grid_cols ?? p.columns) || 1));
      const col = Math.max(0, Number(p.anchor_col ?? p.viewport_col) || 0);
      let startRow;
      if (totalBufferRows !== null && Number.isInteger(p.anchor_row)) {
        startRow = rowsCount - (totalBufferRows - p.anchor_row);
      } else if (Number.isInteger(p.viewport_row)) {
        startRow = rowsCount - visibleHeight + p.viewport_row;
      } else {
        continue;
      }
      const endExclusive = startRow + spanRows;
      if (endExclusive <= 0 || startRow >= rowsCount) continue;
      const clampedStart = Math.max(0, startRow);
      const clampedRows = Math.max(1, Math.min(rowsCount, endExclusive) - clampedStart);
      const width = Number(p.pixel_width || image.width);
      const height = Number(p.pixel_height || image.height);
      out.push({
        key: `g:${p.image_id}:${p.placement_id ?? 0}:${p.ordinal ?? idx}:${p.anchor_row ?? clampedStart}`,
        path: image.path,
        row: clampedStart,
        rows: clampedRows,
        ...(col > 0 ? { col } : {}),
        cols: spanCols,
        ...(width > 0 ? { width } : {}),
        ...(height > 0 ? { height } : {}),
      });
    }
    return out;
  }

  /**
   * The last `lines` rows: scrollback, then the visible screen padded to its
   * height (cmux omits empty rows at the bottom) so the cursor row lines up.
   * Note cmux 2.0 bounds `--lines` and `--limit` strictly to `1..=10_000`.
   */
  async capture(params, lines = 120) {
    const id = this.terminal(params.surface_id);
    const count = Math.min(MAX_CAPTURE_LINES, Math.max(1, Number.isFinite(lines) ? Math.floor(lines) : 120));
    if (id.startsWith('browser_') || id.startsWith('chief_')) {
      const conv = await this.chatConversation({ workspace_id: params.workspace_id, surface_id: params.surface_id, limit: 200 });
      const rendered = [];
      const rawPlacements = [];
      const pushChatImages = (itemId, text, structured) => {
        const imgs = extractLocalImagesFromText(text, structured ?? []);
        for (const [imgIdx, img] of imgs.slice(0, 4).entries()) {
          if (!img?.path || rawPlacements.length >= 16) continue;
          const startRow = rendered.length;
          for (let r = 0; r < CHAT_INLINE_IMAGE_ROWS; r++) rendered.push('');
          rawPlacements.push({
            key: `chat:${itemId}:${imgIdx}`,
            path: img.path,
            row: startRow,
            rows: CHAT_INLINE_IMAGE_ROWS,
            col: 2,
            cols: 56,
          });
          rendered.push('');
        }
      };
      let prevWasTool = false;
      for (const item of conv.items ?? []) {
        if (item.type === 'userMessage') {
          if (prevWasTool) { rendered.push(''); prevWasTool = false; }
          const text = (item.content ?? []).map((c) => c.text ?? '').join('\n').trim();
          const hasImages = Array.isArray(item.images) && item.images.length > 0;
          if (text || hasImages) {
            const display = text || '[图片]';
            for (const [i, line] of display.split('\n').entries()) rendered.push(`${i === 0 ? '\x1b[36m❯\x1b[0m ' : '  '}${line}`);
            rendered.push('');
            pushChatImages(item.id, text, item.images);
          }
        } else if (item.type === 'agentMessage' && (item.text || item.images?.length)) {
          if (prevWasTool) { rendered.push(''); prevWasTool = false; }
          const text = String(item.text ?? '');
          const display = text || '[图片]';
          for (const [i, line] of display.split('\n').entries()) {
            rendered.push(i === 0 ? `\x1b[32m⏺\x1b[0m ${line}` : `  ${line}`);
          }
          rendered.push('');
          pushChatImages(item.id, text, item.images);
        } else if (['toolExecution', 'commandExecution', 'fileChange', 'mcpToolCall'].includes(item.type)) {
          const summary = String(item.command || item.tool || '工具调用').split('\n')[0].trim().slice(0, 96);
          if (summary) {
            rendered.push(`\x1b[2m  ↳ ${summary}\x1b[0m`);
            prevWasTool = true;
          }
          if (item.images?.length) {
            rendered.push('');
            prevWasTool = false;
            pushChatImages(item.id, item.text ?? '', item.images);
          }
        }
      }
      if (!rendered.length) rendered.push('\x1b[2m（暂无对话消息，在下方输入即可发送）\x1b[0m');
      const height = 28;
      const padded = rendered.length >= height ? rendered : [...rendered, ...Array(height - rendered.length).fill('')];
      const finalRows = padded.slice(-count);
      const drop = Math.max(0, padded.length - count);
      const inlineImages = rawPlacements.flatMap((p) => {
        const startRow = p.row - drop;
        const endExclusive = startRow + p.rows;
        if (endExclusive <= 0 || startRow >= finalRows.length) return [];
        const clampedStart = Math.max(0, startRow);
        return [{ ...p, row: clampedStart, rows: Math.max(1, Math.min(finalRows.length, endExclusive) - clampedStart) }];
      });
      const surface = {
        id,
        ref: id,
        workspace_id: params.workspace_id,
        type: 'terminal',
        cols: 100,
        height,
        cursor: { x: 0, y: Math.min(height - 1, rendered.length) },
        ...(inlineImages.length ? { inline_images: inlineImages } : {}),
      };
      return { surface, rows: finalRows };
    }
    const [screen, watcher] = await Promise.all([
      this.cli(['terminal', id, 'screen', 'read', '--details']),
      this.ensureGraphicsWatcher(id),
    ]);
    const visibleSource = typeof screen.styled_text === 'string' ? screen.styled_text : String(screen.text ?? '');
    const visibleText = visibleSource.split('\n');
    const height = Math.max(1, Number(screen.rows) || visibleText.length);
    const visible = [...visibleText.slice(0, height), ...Array(Math.max(0, height - visibleText.length)).fill('')];
    let rows = visible;
    if (count > height) {
      const cached = this.screens.get(id);
      if (cached && cached.revision === screen.revision && cached.count === count) rows = cached.rows;
      else {
        let fetched = null, sameRevision = true;
        if (this.useStyledHistory && this.styledHistorySupported !== false) {
          try {
            const history = await this.cli(['terminal', id, 'history', 'read', '--styled', '--limit', String(Math.min(MAX_CAPTURE_LINES, count - height))]);
            const rawLines = Array.isArray(history) ? history : Array.isArray(history?.lines) ? history.lines : Array.isArray(history?.entries) ? history.entries : null;
            if (rawLines) {
              this.styledHistorySupported = true;
              const scrollback = rawLines.map((item) => (typeof item === 'string' ? item : String(item?.styled_text ?? item?.ansi ?? item?.text ?? '')));
              fetched = [...scrollback, ...visible];
            } else {
              this.styledHistorySupported = false;
            }
          } catch {
            this.styledHistorySupported = false;
          }
        }
        if (!fetched) {
          const all = await this.cli(['terminal', id, 'screen', 'read', '--lines', String(count), '--details']);
          const text = String(all.styled_text ?? all.text ?? '').split('\n');
          fetched = [...text.slice(0, Math.max(0, text.length - visibleText.length)), ...visible];
          sameRevision = all.revision === screen.revision;
        }
        rows = fetched;
        if (sameRevision) {
          this.screens.set(id, { revision: screen.revision, count, rows });
          while (this.screens.size > 16) this.screens.delete(this.screens.keys().next().value);
        }
      }
    }
    const finalRows = rows.slice(-count);
    const inlineImages = this.computeTerminalInlineImages(watcher, finalRows.length, height);
    const surface = {
      id,
      ref: id,
      workspace_id: params.workspace_id,
      type: 'terminal',
      cols: Number(screen.cols) || 80,
      height,
      cursor: { x: Number(screen.cursor_col) || 0, y: Number(screen.cursor_row) || 0 },
      ...(inlineImages.length ? { inline_images: inlineImages } : {}),
    };
    return { surface, rows: finalRows };
  }

  /** Sends several keys in order, batching consecutive key chords into one `terminal <id> keys` call. */
  async sendKeys(p, keys) {
    const parsed = keys.map(cmuxKey);
    const surface = await this.surface(p);
    if (surface.cmux_chat) return {};
    let i = 0;
    while (i < parsed.length) {
      if (parsed[i].chord) {
        const chords = [];
        while (i < parsed.length && parsed[i].chord) { chords.push(parsed[i].chord); i++; }
        await this.cli(['terminal', p.surface_id, 'keys', ...chords]);
      } else {
        let text = '';
        while (i < parsed.length && !parsed[i].chord) { text += parsed[i].text; i++; }
        await this.cli(['terminal', p.surface_id, 'write'], text);
      }
    }
    return {};
  }

  releaseViewportLease(key) {
    const lease = this.viewportLeases.get(key);
    if (!lease) return;
    this.viewportLeases.delete(key);
    try { lease.child?.kill('SIGTERM'); } catch {}
  }

  async viewport(p = {}) {
    if (!p.clear && p.viewport_columns === undefined && p.viewport_rows === undefined) {
      const s = await this.surface(p);
      return { columns: Number(s.cols) || 80, rows: Number(s.height) || 24 };
    }
    const id = this.terminal(p.surface_id);
    const surface = await this.surface(p);
    if (surface.cmux_chat) {
      if (p.clear === true) return { ok: true };
      throw new RpcError('method_not_found', '原生对话标签不需要调整终端列宽');
    }
    const clientId = typeof p.client_id === 'string' && p.client_id.trim() ? p.client_id.trim().slice(0, 80) : 'panecast-phone';
    const key = `${clientId}\n${id}`;
    const generation = Number.isFinite(p.viewport_generation) ? Number(p.viewport_generation) : Date.now();
    const existing = this.viewportLeases.get(key);
    if (existing && generation < existing.generation) {
      return { ok: true, ignored: true };
    }
    if (p.clear === true) {
      this.releaseViewportLease(key);
      return { ok: true };
    }
    const cols = Number(p.viewport_columns), rows = Number(p.viewport_rows);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 20 || cols > 500 || rows < 5 || rows > 300) {
      throw new RpcError('invalid_params', '终端尺寸超出允许范围');
    }
    if (existing && existing.cols === cols && existing.rows === rows && existing.child?.exitCode === null) {
      existing.generation = generation;
      return { ok: true, columns: cols, rows };
    }
    this.releaseViewportLease(key);
    const child = this.spawnAttach(
      this.binary,
      ['--session', this.session, 'terminal', id, 'attach', '--cols', String(cols), '--rows', String(rows), '--read-only', '--jsonl'],
      { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true, ...(this.childEnv ? { env: this.childEnv } : {}) },
    );
    const entry = { child, cols, rows, generation };
    child.on?.('error', () => { if (this.viewportLeases.get(key) === entry) this.viewportLeases.delete(key); });
    child.on?.('exit', () => { if (this.viewportLeases.get(key) === entry) this.viewportLeases.delete(key); });
    this.viewportLeases.set(key, entry);
    return { ok: true, columns: cols, rows };
  }

  async notifications() {
    const raw = await this.cli(['notification', 'list']).catch(() => null);
    const items = Array.isArray(raw) ? raw : Array.isArray(raw?.notifications) ? raw.notifications : [];
    return {
      notifications: items
        .filter((n) => n && typeof n.id === 'string' && n.id)
        .map((n) => ({
          id: n.id,
          title: String(n.title ?? ''),
          subtitle: String(n.subtitle ?? ''),
          body: String(n.body ?? ''),
          ...(typeof n.workspace_id === 'string' && n.workspace_id ? { workspace_id: n.workspace_id } : {}),
          ...((typeof n.terminal_id === 'string' && n.terminal_id) || (typeof n.surface_id === 'string' && n.surface_id)
            ? { surface_id: String(n.terminal_id ?? n.surface_id) }
            : {}),
          ...(typeof (n.tab_title ?? n.terminal_title) === 'string' ? { tab_title: String(n.tab_title ?? n.terminal_title) } : {}),
          is_read: Boolean(n.is_read ?? n.read ?? n.acknowledged),
          ts: typeof n.created_at_ms === 'number' ? n.created_at_ms / 1000 : Number(n.ts) || Date.now() / 1000,
        })),
    };
  }

  async screenshot(p = {}) {
    const outPath = join(tmpdir(), `panecast-cmux-${randomUUID()}.png`);
    const paneId = typeof p.pane_id === 'string' && p.pane_id ? p.pane_id : null;
    const sockets = [];
    if (this.appSocket) {
      sockets.push(this.appSocket);
      if (this.appSocket.startsWith('/tmp/')) {
        sockets.push(join(homedir(), '.local', 'state', 'cmux-next', this.appSocket.slice('/tmp/'.length)));
      }
    }
    for (const sock of sockets) {
      try {
        const res = await this.controlCall(sock, 'action.run', {
          id: paneId ? 'pane.screenshot' : 'window.screenshot',
          args: { out: outPath, ...(paneId ? { pane: paneId } : {}) },
        });
        return { path: typeof res?.path === 'string' && res.path.startsWith('/') ? res.path : outPath };
      } catch {}
    }
    try {
      const cliArgs = paneId
        ? ['pane', 'screenshot', '--pane', paneId, '--out', outPath]
        : ['window', 'screenshot', '--out', outPath];
      const res = await this.cli(cliArgs);
      return { path: typeof res?.path === 'string' && res.path.startsWith('/') ? res.path : outPath };
    } catch (error) {
      throw new RpcError('snapshot_failed', error?.message || '未能截取 cmux 画面');
    }
  }

  close() {
    for (const key of [...this.viewportLeases.keys()]) this.releaseViewportLease(key);
    for (const id of [...this.graphicsWatchers.keys()]) this.releaseGraphicsWatcher(id);
    this.screens.clear();
  }

  async dispatch(method, p = {}) {
    switch (method) {
      case 'window.list': {
        const snapshot = await this.snapshot();
        if (!snapshot) {
          const label = Number(this.cmuxVersion) >= 2 ? 'cmux' : 'cmux DR2';
          throw new RpcError('backend_unavailable', `${label} 没有运行，请在电脑上打开 ${label}`);
        }
        return { windows: [{ id: 'cmux', ref: 'cmux', index: 0, key: true, workspace_count: (snapshot.workspaces ?? []).length }] };
      }
      case 'workspace.list': return { window_id: 'cmux', workspaces: await this.workspaces() };
      case 'workspace.create': {
        const name = String(p.title || p.name || '手机新建').replace(/[\r\n\t]/g, ' ').slice(0, 80);
        const args = ['workspace', 'create', '--name', name];
        if (typeof p.cwd === 'string' && p.cwd.trim()) args.push('--cwd', p.cwd.trim());
        if (typeof p.initial_command === 'string' && p.initial_command.trim()) args.push('--shell', p.initial_command);
        const created = await this.cli(args);
        return {
          workspace_id: created.workspace_id,
          ...(typeof created.terminal_id === 'string' ? { surface_id: created.terminal_id } : {}),
          workspace: { id: created.workspace_id, title: name },
        };
      }
      case 'workspace.rename': await this.cli(['workspace', this.workspace(p.workspace_id), 'rename', '--name', String(p.title ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 80)]); return {};
      case 'workspace.close': await this.cli(['workspace', this.workspace(p.workspace_id), 'close']); return {};
      case 'workspace.select': this.workspace(p.workspace_id); return {};
      case 'surface.list': return { workspace_id: p.workspace_id, surfaces: await this.surfaces(p.workspace_id) };
      case 'surface.create': {
        const args = ['tab', 'create', 'terminal', '--workspace', this.workspace(p.workspace_id)];
        if (typeof p.title === 'string' && p.title.trim()) args.push('--name', p.title.replace(/[\r\n\t]/g, ' ').slice(0, 80));
        if (typeof p.cwd === 'string' && p.cwd.trim()) args.push('--cwd', p.cwd.trim());
        if (typeof p.initial_command === 'string' && p.initial_command.trim()) args.push('--shell', p.initial_command);
        const created = await this.cli(args);
        return { workspace_id: p.workspace_id, surface_id: created.terminal_id, surface: { id: created.terminal_id, type: 'terminal' } };
      }
      case 'surface.close': {
        const surface = await this.surface(p);
        if ((await this.surfaces(p.workspace_id)).length <= 1) throw new RpcError('last_surface', '不能关闭工作区里的最后一个终端');
        if (surface.cmux_chat && surface.tab_id) await this.cli(['tab', surface.tab_id, 'close']);
        else await this.cli(['terminal', p.surface_id, 'close']);
        return {};
      }
      case 'surface.focus': await this.surface(p); return {}; // Viewing from the phone never moves focus on the computer.
      case 'surface.action': {
        const surface = await this.surface(p);
        if (!surface.tab_id || !ID.tab.test(surface.tab_id)) throw new RpcError('method_not_found', '当前 cmux 版本不支持重命名标签');
        if (p.action === 'rename') {
          const title = String(p.title ?? '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 80);
          if (!title) throw new RpcError('invalid_params', '名称或目标无效');
          await this.cli(['tab', surface.tab_id, 'rename', '--name', title]);
          return {};
        }
        if (p.action === 'clear_name') {
          try { await this.cli(['tab', surface.tab_id, 'rename', '--clear']); }
          catch { await this.cli(['tab', surface.tab_id, 'rename', '--name', '']); }
          return {};
        }
        throw new RpcError('invalid_params', '不支持这个标签操作');
      }
      case 'surface.resume.get': {
        const surface = await this.surface(p);
        return { workspace_id: p.workspace_id, surface_id: p.surface_id, resume_binding: surface.resume_binding ?? null };
      }
      case 'terminal.conversation': return this.chatConversation(p);
      case 'surface.send_key': {
        const surface = await this.surface(p);
        if (surface.cmux_chat) return {};
        const key = cmuxKey(p.key);
        if (key.chord) await this.cli(['terminal', p.surface_id, 'keys', key.chord]);
        else await this.cli(['terminal', p.surface_id, 'write'], key.text);
        return {};
      }
      case 'surface.send_text': {
        const surface = await this.surface(p);
        if (typeof p.text !== 'string' || Buffer.byteLength(p.text) > 512 * 1024) throw new RpcError('invalid_params', '输入过大');
        if (surface.cmux_chat) {
          const trimmed = p.text.trim();
          if (!trimmed) return {};
          if (surface.cmux_chat.kind === 'chief') {
            await this.appCli(['chat', 'send', '--to', surface.cmux_chat.target || 'chief', '--text', trimmed]);
          } else if (surface.cmux_chat.chief_managed && surface.cmux_chat.acpmux_home) {
            await this.acpmuxSend(surface.cmux_chat.acpmux_home, surface.cmux_chat.session_id, trimmed);
          } else {
            try {
              await this.cli(['chat', 'send', surface.cmux_chat.session_id, '-'], trimmed);
            } catch (error) {
              if (surface.cmux_chat.acpmux_home) {
                await this.acpmuxSend(surface.cmux_chat.acpmux_home, surface.cmux_chat.session_id, trimmed);
              } else throw error;
            }
          }
          return {};
        }
        await this.cli(['terminal', p.surface_id, 'write'], p.text); return {};
      }
      case 'surface.read_text': return { text: (await this.capture(p, p.lines)).rows.join('\n') };
      case 'terminal.replay':
      case 'terminal.scroll': {
        const id = this.terminal(p.surface_id);
        if (!(Number(this.cmuxVersion) >= 2) || !id.startsWith('term_') || (method === 'terminal.replay' && p.fields !== 'mode')) {
          throw new RpcError('method_not_found', '这个终端来源不支持此操作');
        }
        if (method === 'terminal.replay') {
          await this.surface(p);
          const grid = scrollMode(await this.cli(['terminal', id, 'state', 'read'], undefined, MAX_STATE_JSON_BYTES));
          return { workspace_id: p.workspace_id, surface_id: id, columns: grid.columns, rows: grid.rows, render_grid: grid };
        }
        const { delta_lines: delta, row, col } = p;
        if (!Number.isInteger(delta) || !delta || Math.abs(delta) > 120
          || ![row, col].every(n => Number.isInteger(n) && n >= 0 && n <= 65535)) {
          throw new RpcError('invalid_params', '滚动距离或位置无效');
        }
        await this.surface(p);
        // Panecast uses positive travel for older output. cmux uses negative wheel rows for up.
        await this.cli(['terminal', id, 'mouse', 'wheel', '--row', String(row), '--column', String(col), '--delta-rows', String(-delta)]);
        return {};
      }
      case 'terminal.viewport': return this.viewport(p);
      case 'notification.list': return this.notifications();
      case 'window.screenshot':
      case 'pane.screenshot': return this.screenshot(p);
      case 'relay.diagnostics': {
        const ready = Boolean(await this.snapshot());
        return { backend: 'cmux-tui', backend_ready: ready, project_access: true };
      }
      case 'host.battery': return { available: false };
      default:
        if (method.startsWith('project.')) {
          const surface = await this.surface(p);
          const folder = surface.cwd || (typeof surface.file_path === 'string' && surface.file_path.startsWith('/') ? dirname(surface.file_path) : null);
          if (!folder) throw new RpcError('not_found', '无法确定这个终端的目录');
          return project(method, folder, p.path ?? '');
        }
        throw new RpcError('method_not_found', `不支持 ${method}`);
    }
  }
}

/** The cmux TUI binary: an explicit path, then PATH. */
export async function findCmuxTui({ env = process.env, platform = process.platform } = {}) {
  const file = platform === 'win32' ? 'cmux-tui.exe' : 'cmux-tui';
  const path = env.PATH ?? env.Path ?? '';
  const candidates = [env.PANECAST_CMUX_TUI, ...path.split(platform === 'win32' ? ';' : delimiter).filter(Boolean).map((dir) => join(dir, file))];
  for (const candidate of candidates) {
    if (!candidate || !isAbsolute(candidate)) continue;
    try { await access(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK); return candidate; } catch {}
  }
  return null;
}

/**
 * Keeps a headless owner of the source's session running, so the phone sees
 * the terminals even while no cmux window is open. A window opened later
 * attaches to the same session. Checks every `interval`; an owner started by
 * someone else is left alone.
 */
export class CmuxTuiOwner {
  constructor({ execute = invoke, spawnProcess = spawn, log = () => {}, interval = 10_000 } = {}) {
    Object.assign(this, { execute, spawnProcess, log, interval });
    this.sources = []; this.children = new Map(); this.timer = null; this.checking = false;
  }

  sync(sources = []) {
    this.sources = sources.filter((s) => s.type === 'cmux-tui' && s.owner && typeof s.binary === 'string' && isAbsolute(s.binary));
    clearInterval(this.timer); this.timer = null;
    if (this.sources.length) { this.timer = setInterval(() => void this.check(), this.interval); this.timer.unref?.(); }
    return this.check();
  }

  async check() {
    if (this.checking) return; this.checking = true;
    try {
      for (const source of this.sources) {
        const session = source.session ?? 'main';
        if (!SESSION.test(session)) continue;
        const key = `${source.binary}\n${session}`;
        if (this.children.get(key)?.exitCode === null) continue;
        const verb = Number(source.cmux_version) >= 2 ? 'daemon' : 'server';
        const { code } = await this.execute(source.binary, [verb, 'status', '--session', session, '--json']).catch(() => ({ code: 1 }));
        if (code === 0) continue;
        this.log(`starting cmux session ${session}`);
        const child = this.spawnProcess(source.binary, [verb, 'start', '--session', session], { stdio: 'ignore', windowsHide: true });
        child.on?.('error', () => this.log('cmux session could not start'));
        this.children.set(key, child);
      }
    } finally { this.checking = false; }
  }

  /** Stops supervising; the session owner keeps running for open windows. */
  close() { clearInterval(this.timer); this.timer = null; this.sources = []; }
}

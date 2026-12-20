import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, constants } from 'node:fs/promises';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RpcError, project } from './tmux.mjs';

/**
 * cmux TUI (`cmux-tui` and macOS cmux 2.0 `CmuxNext` bundled `cmux` CLI)
 * as a terminal source. Every operation is a public CLI call with `--json`
 * against a named session (`main` or `cmux-app*`).
 */
const ID = {
  workspace: /^ws_[0-9a-f]{8,64}$/,
  terminal: /^(?:term|browser)_[0-9a-f]{8,64}$/,
  tab: /^tab_[0-9a-f]{8,64}$/,
};
const SESSION = /^[\w.-]{1,64}$/;
const MAX_CAPTURE_LINES = 10_000;
const GROUPS_CACHE_TTL_MS = 1500;
const CHATS_CACHE_TTL_MS = 3000;

function cleanChatTitle(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/^From another agent\s*\([^)]*\),?\s*not the person:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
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

export class CmuxTuiBackend {
  constructor({
    binary,
    session = 'main',
    cmuxVersion = null,
    bundleId = null,
    bundledTag = null,
    appSocket = null,
    styledHistory = undefined,
    execute = invoke,
    spawnAttach = spawn,
    controlCall = callCmuxControlSocket,
  } = {}) {
    if (typeof binary !== 'string' || !isAbsolute(binary)) throw new Error('cmux TUI needs an absolute binary path');
    if (!SESSION.test(session)) throw new Error('invalid cmux session name');
    Object.assign(this, { binary, session, cmuxVersion, bundleId, bundledTag, appSocket, execute, spawnAttach, controlCall });
    this.childEnv = buildCmuxEnv({ bundleId, bundledTag, appSocket });
    this.useStyledHistory = styledHistory ?? (Number(cmuxVersion) >= 2);
    this.styledHistorySupported = undefined;
    this.groupsUnsupported = false;
    this.groupsCache = null;
    this.chatsCache = null;
    this.screens = new Map();
    this.viewportLeases = new Map();
  }

  async cli(args, input) {
    const { code, stdout, stderr } = this.childEnv
      ? await this.execute(this.binary, ['--session', this.session, ...args, '--json'], input, undefined, { env: this.childEnv })
      : await this.execute(this.binary, ['--session', this.session, ...args, '--json'], input);
    let value;
    try { value = stdout.trim() ? JSON.parse(stdout) : null; } catch { value = null; }
    if (code === 0) return value?.value !== undefined && value?.generation ? value.value : value;
    // Exit 3: the session owner is not running (or not reachable).
    if (code === 3) {
      const label = Number(this.cmuxVersion) >= 2 ? 'cmux' : 'cmux DR2';
      throw new RpcError('backend_unavailable', `${label} 没有运行，请在电脑上打开 ${label}`);
    }
    if (value?.code === 'not_found' || /not[_ ]found/i.test(value?.code ?? '')) throw new RpcError('not_found', '这个终端已经关闭');
    throw new RpcError('backend_error', value?.message ?? (stderr.trim() || 'cmux 命令失败'));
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
      const raw = await this.cli(['chats', 'list']);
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
    const hasConversationTabs = Number(this.cmuxVersion) >= 2
      && (snapshot.tabs ?? []).some((t) => t?.content_kind === 'conversation');
    const chats = hasConversationTabs ? await this.chatsBySession() : new Map();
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
    for (const screen of (snapshot.screens ?? []).filter((s) => s.workspace_id === workspaceId).sort(byIndex)) {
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
              const rawHarness = String(agentSession.harness ?? 'codex').toLowerCase();
              const kind = rawHarness.startsWith('claude') ? 'claude' : rawHarness.startsWith('antigravity') ? 'antigravity' : 'codex';
              const meta = chats.get(agentSession.session);
              const fallbackLabel = kind === 'claude' ? 'Claude 对话' : kind === 'antigravity' ? 'Antigravity 对话' : 'Codex 对话';
              surfaces.push({
                id: tab.content_id,
                ref: tab.content_id,
                pane_id: pane.id,
                ...(typeof tab.id === 'string' ? { tab_id: tab.id } : {}),
                workspace_id: workspaceId,
                index: surfaces.length,
                type: 'terminal',
                cmux_chat: { kind: 'agent', harness: kind, session_id: agentSession.session },
                title: tab.name || meta?.title || `${fallbackLabel} ${surfaces.length + 1}`,
                focused: Boolean(screen.focused && pane.focused && tab.focused),
                selected_in_pane: Boolean(tab.focused),
                cols: 100,
                height: 32,
                cursor: { x: 0, y: 0 },
                ...(meta?.cwd ? { cwd: meta.cwd } : {}),
                resume_binding: { kind, checkpoint_id: agentSession.session, execution_location: 'local' },
              });
            } else if (page === 'home-dock') {
              surfaces.push({
                id: tab.content_id,
                ref: tab.content_id,
                pane_id: pane.id,
                ...(typeof tab.id === 'string' ? { tab_id: tab.id } : {}),
                workspace_id: workspaceId,
                index: surfaces.length,
                type: 'terminal',
                cmux_chat: { kind: 'chief', target: 'chief' },
                title: tab.name || 'Chief 总管',
                focused: Boolean(screen.focused && pane.focused && tab.focused),
                selected_in_pane: Boolean(tab.focused),
                cols: 100,
                height: 32,
                cursor: { x: 0, y: 0 },
                cwd: homedir(),
              });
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
      const raw = await this.cli(['chat', 'read', '--to', chat.target || 'chief', '--last', '80']).catch(() => []);
      const messages = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
      const items = messages.flatMap((m, idx) => {
        const text = String(m?.text ?? '').trim();
        if (!text) return [];
        const seq = Number.isFinite(Number(m?.seq)) ? Number(m.seq) : idx + 1;
        const isUser = String(m?.author ?? '').startsWith('user') || m?.author === 'me';
        const itemId = String(m?.id ?? `chief:${seq}`);
        return [isUser
          ? { id: itemId, type: 'userMessage', content: [{ type: 'text', text }], sequence: seq, updatedSequence: seq }
          : { id: itemId, type: 'agentMessage', text, phase: 'final', sequence: seq, updatedSequence: seq }];
      });
      const convId = String(messages[0]?.conversation ?? 'cmux-chief');
      const revision = createHash('sha256').update(JSON.stringify([convId, items])).digest('hex').slice(0, 24);
      return {
        available: true,
        provider: 'codex',
        conversation_id: convId,
        generation: '1',
        revision,
        active: false,
        items,
        next_cursor: null,
      };
    }

    const raw = await this.cli(['chat', 'read', chat.session_id, '--limit', '120']).catch(() => null);
    const rawItems = Array.isArray(raw?.items) ? raw.items : [];
    const items = rawItems.flatMap((entry, idx) => {
      const seq = Number.isFinite(Number(entry?.id)) ? Number(entry.id) : idx + 1;
      const itemId = `${chat.session_id}:${seq}`;
      const role = String(entry?.role ?? '');
      const text = String(entry?.text ?? '').trim();
      if (role === 'user' && text) {
        return [{ id: itemId, type: 'userMessage', content: [{ type: 'text', text }], sequence: seq, updatedSequence: seq }];
      }
      if (role === 'assistant' && text) {
        return [{ id: itemId, type: 'agentMessage', text, phase: 'final', sequence: seq, updatedSequence: seq }];
      }
      if (role === 'tool' && entry?.tool) {
        const status = /progress|running/i.test(String(entry.tool.status ?? '')) ? 'inProgress' : /fail|error/i.test(String(entry.tool.status ?? '')) ? 'failed' : 'completed';
        return [{
          id: String(entry.tool.id ?? itemId),
          type: entry.tool.kind === 'execute' ? 'commandExecution' : 'toolExecution',
          tool: String(entry.tool.kind ?? 'tool'),
          command: text || String(entry.tool.kind ?? 'tool'),
          text,
          status,
          sequence: seq,
          updatedSequence: seq,
        }];
      }
      return [];
    });
    const active = items.some((i) => i.status === 'inProgress');
    const revision = createHash('sha256').update(JSON.stringify([chat.session_id, active, items])).digest('hex').slice(0, 24);
    return {
      available: true,
      provider: chat.harness || 'codex',
      conversation_id: chat.session_id,
      generation: '1',
      revision,
      active,
      items,
      next_cursor: null,
    };
  }

  /**
   * The last `lines` rows: scrollback, then the visible screen padded to its
   * height (cmux omits empty rows at the bottom) so the cursor row lines up.
   * Note cmux 2.0 bounds `--lines` and `--limit` strictly to `1..=10_000`.
   */
  async capture(params, lines = 120) {
    const id = this.terminal(params.surface_id);
    const count = Math.min(MAX_CAPTURE_LINES, Math.max(1, Number.isFinite(lines) ? Math.floor(lines) : 120));
    if (id.startsWith('browser_')) {
      const conv = await this.chatConversation(params);
      const rendered = [];
      for (const item of conv.items ?? []) {
        if (item.type === 'userMessage') {
          const text = (item.content ?? []).map((c) => c.text ?? '').join('\n').trim();
          if (text) {
            for (const [i, line] of text.split('\n').entries()) rendered.push(`${i === 0 ? '\x1b[36m❯\x1b[0m ' : '  '}${line}`);
            rendered.push('');
          }
        } else if (item.type === 'agentMessage' && item.text) {
          for (const line of String(item.text).split('\n')) rendered.push(line);
          rendered.push('');
        }
      }
      const height = 28;
      const padded = rendered.length >= height ? rendered : [...rendered, ...Array(height - rendered.length).fill('')];
      const surface = { id, ref: id, workspace_id: params.workspace_id, type: 'terminal', cols: 100, height, cursor: { x: 0, y: Math.min(height - 1, rendered.length) } };
      return { surface, rows: padded.slice(-count) };
    }
    const screen = await this.cli(['terminal', id, 'screen', 'read', '--details']);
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
    const surface = { id, ref: id, workspace_id: params.workspace_id, type: 'terminal', cols: Number(screen.cols) || 80, height,
      cursor: { x: Number(screen.cursor_col) || 0, y: Number(screen.cursor_row) || 0 } };
    return { surface, rows: rows.slice(-count) };
  }

  /** Sends several keys in order, batching consecutive key chords into one `terminal <id> keys` call. */
  async sendKeys(p, keys) {
    const parsed = keys.map(cmuxKey);
    await this.surface(p);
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
    await this.surface(p);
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
            await this.cli(['chat', 'send', '--to', surface.cmux_chat.target || 'chief', '--text', trimmed]);
          } else {
            await this.cli(['chat', 'send', surface.cmux_chat.session_id, '-'], trimmed);
          }
          return {};
        }
        await this.cli(['terminal', p.surface_id, 'write'], p.text); return {};
      }
      case 'surface.read_text': return { text: (await this.capture(p, p.lines)).rows.join('\n') };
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

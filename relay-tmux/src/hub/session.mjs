import { RelaySession, inputItems, sendInputItems } from '../server.mjs';
import { RpcError } from '../tmux.mjs';
import { CmuxRelayPeer, cmuxPollDelay } from './cmux-peer.mjs';
import { scopeResult, scoped, targetParams } from './ids.mjs';
import { randomUUID } from 'node:crypto';
import { realpath, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { listShareDirectory, readShareFile } from './share-files.mjs';
import { SyncFolder, ownerSyncRoot, syncDirectories, syncDispatch, syncInfo } from './folder-sync.mjs';
import { TERMINAL_TYPES } from './registry.mjs';
import { TerminalConversationReader, localConversationSource, recentFolders } from './terminal-conversation.mjs';
import { shareConversationBinding } from './share-binding.mjs';
import { AntigravityProcesses } from './antigravity.mjs';
import { ClaudeProcesses } from './claude-processes.mjs';
import { CodexProcesses } from './codex-processes.mjs';

const READS = new Set(['window.list', 'workspace.list', 'surface.list', 'surface.subscribe', 'surface.unsubscribe', 'surface.history', 'surface.read_text', 'surface.snapshot', 'terminal.replay', 'terminal.conversation', 'project.list', 'project.read', 'project.diff', 'relay.diagnostics', 'host.battery']);
const WRITES = new Set(['workspace.create', 'workspace.rename', 'workspace.close', 'workspace.select', 'surface.create', 'surface.close', 'surface.focus', 'surface.send_key', 'surface.send_text', 'surface.input', 'terminal.scroll', 'terminal.paste', 'terminal.viewport', 'surface.action', 'notification.create']);
const MAX_BATCH = 64, BATCH_PARALLEL = 4;
/** Codex events that only a view of that thread uses: streamed items, deltas, progress. */
const STREAM_EVENT = /^(item[./]|tool[./]|message[./])|[./](delta|progress|started|updated)$/;
/** Codex threads a connection follows; a desktop shows a few at a time. */
const WATCHED_THREADS = 64;
/** A terminal's resume binding changes when an agent starts or exits in it; polls in between reuse it. */
export const RESUME_BINDING_TTL_MS = 3000;
const NO_CONVERSATION = () => ({ available: false, provider: 'terminal', conversation_id: null, items: [], next_cursor: null });

/** The part of a `terminal.replay` answer that says how the terminal scrolls (`fields: 'mode'`). */
export function replayMode(result) {
  const grid = result?.render_grid;
  if (!grid || typeof grid !== 'object') return result;
  const { surface_id, workspace_id, columns, rows } = result;
  return { surface_id, workspace_id, columns, rows, render_grid: { columns: grid.columns, rows: grid.rows, active_screen: grid.active_screen, modes: grid.modes } };
}

/** A phone keeps one authenticated connection while sources keep independent transports. */
/** Explains the two cmux failures a user can fix: cmux not running, or cmux refusing the relay. */
export function cmuxProblem(error) {
  const message = String(error?.message ?? '');
  if (/Access denied/i.test(message)) return 'cmux 拒绝了网关的连接。请在 cmux 设置中把「套接字控制模式」改为「自动化模式」，或在 cmux 终端里运行一次 panecast restart';
  if (/socketMissing|connectFailed/.test(message)) return '没有找到正在运行的 cmux，请先打开 cmux';
  return null;
}

export class HubSession extends RelaySession {
  /** `fileLinks`: download links through the broker's file relay (share-files.mjs), for project.file.link. */
  constructor(registry, config, send, close, notify, { fileLinks = null, presence = null } = {}) {
    super(registry, config, send, close, notify);
    this.fileLinks = fileLinks; this.presence = presence;
    this.registry = registry; this.clients = new Map(); this.savedSubscriptions = new Map(); this.restoreNeeded = new Set(); this.restoring = new Set(); this.retryAt = new Map();
    this.watchedThreads = new Map();
    this.phoneViewports = new Map();
    this.viewportSessionId = randomUUID().slice(0, 8);
    this.unlisten = registry.onEvent((frame) => {
      if (frame.name === 'source.changed') {
        for (const id of frame.payload.source_ids) {
          this.clients.get(id)?.close(); this.clients.delete(id); this.savedSubscriptions.delete(id); this.restoreNeeded.delete(id);
          for (const [key, entry] of this.phoneViewports) if (entry.id === id) this.phoneViewports.delete(key);
        }
      }
      // The hub publishes registry events once and journals them independently
      // of phone sessions; this listener only invalidates local transports.
    });
  }

  dispose() {
    this.unlisten?.();
    const pendingByClient = new Map();
    for (const entry of this.phoneViewports.values()) {
      const clearParams = {
        workspace_id: entry.workspaceId,
        surface_id: entry.surfaceId,
        client_id: entry.clientId,
        clear: true,
        viewport_generation: Math.max(entry.generation + 1, Date.now()),
      };
      const source = this.registry.sources.get(entry.id);
      if (source && TERMINAL_TYPES.includes(source.config.type)) {
        void source.backend?.dispatch('terminal.viewport', clearParams).catch(() => {});
      } else {
        const client = this.clients.get(entry.id);
        if (client && !client.closed) {
          const list = pendingByClient.get(client) ?? [];
          list.push(client.call('terminal.viewport', clearParams).catch(() => {}));
          pendingByClient.set(client, list);
        }
      }
    }
    this.phoneViewports.clear();
    for (const client of this.clients.values()) {
      const pending = pendingByClient.get(client);
      if (pending?.length) {
        const timeout = setTimeout(() => client.close(), 1200);
        timeout.unref?.();
        void Promise.allSettled(pending).finally(() => { clearTimeout(timeout); client.close(); });
      } else {
        client.close();
      }
    }
    this.clients.clear();
    this.watchedThreads.clear();
    super.dispose();
  }

  /**
   * Whether this connection gets a hub event the journal does not keep. A
   * Codex thread's stream (items, deltas) goes only to connections that
   * opened, read or wrote that thread; everything else goes to all.
   */
  wantsEvent(frame) {
    if (frame?.category !== 'agent' || typeof frame.name !== 'string' || !STREAM_EVENT.test(frame.name)) return true;
    const p = frame.payload ?? {}, thread = p.threadId ?? p.thread_id;
    if (p.request_id != null || typeof p.source_id !== 'string' || typeof thread !== 'string') return true;
    return this.watchedThreads.has(`${p.source_id}\n${thread}`);
  }

  watchThread(sourceId, threadId) {
    if (typeof sourceId !== 'string' || typeof threadId !== 'string' || !threadId) return;
    const key = `${sourceId}\n${threadId}`;
    this.watchedThreads.delete(key); this.watchedThreads.set(key, true);
    while (this.watchedThreads.size > WATCHED_THREADS) this.watchedThreads.delete(this.watchedThreads.keys().next().value);
  }
  tick() {
    for (const client of this.clients.values()) client.tick?.();
    for (const [id, subscriptions] of this.savedSubscriptions) {
      if (subscriptions.size && (this.clients.get(id)?.closed || this.restoreNeeded.has(id)) && !this.restoring.has(id) && Date.now() >= (this.retryAt.get(id) ?? 0)) void this.restore(id);
    }
  }

  async restore(id) {
    this.restoring.add(id);
    try {
      const client = this.client(id);
      for (const params of this.savedSubscriptions.get(id)?.values() ?? []) await client.call('surface.subscribe', params);
      this.restoreNeeded.delete(id); this.retryAt.delete(id);
      if (!this.disposed) this.send({ type: 'event', category: 'source', name: 'source.reconnected', payload: { source_id: id } });
    } catch { this.retryAt.set(id, Date.now() + 3000); }
    finally { this.restoring.delete(id); }
  }

  client(id) {
    // Work still running after the connection ended must not open a transport nobody will close.
    if (this.disposed) throw new RpcError('closed', '连接已断开');
    const source = this.registry.get(id), c = source.config;
    let client = this.clients.get(id);
    if (client?.closed) { client.close(); this.clients.delete(id); client = null; if (this.savedSubscriptions.get(id)?.size) this.restoreNeeded.add(id); }
    if (client) return client;
    if (TERMINAL_TYPES.includes(c.type)) {
      const backend = this.registry.backend(id);
      const session = new RelaySession(backend, this.config, (frame) => this.forward(id, frame), () => {}, (payload) => this.notify(scopeResult(id, payload, true)));
      // Its screens go out on this connection's transport: wait while that is backed up.
      session.congested = () => this.congested?.() ?? false;
      void session.process(JSON.stringify({ protocolVersion: 1, deviceId: 'hub' }));
      client = { call: (method, params) => session.dispatch(method, params), tick: () => session.tick(), close: () => session.dispose() };
    } else if (c.type === 'cmux') {
      client = new CmuxRelayPeer(c);
      client.onMessage((frame) => this.forward(id, frame));
    } else throw new RpcError('invalid_source', 'Codex 会话请从连接源页面打开');
    this.clients.set(id, client); return client;
  }

  forward(id, frame) {
    if (this.disposed || !this.hello || !this.registry.sources.has(id)) return;
    if (frame.method === 'panecast/disconnected') {
      this.send({ type: 'event', category: 'source', name: 'source.disconnected', payload: { source_id: id } });
      return;
    }
    if (typeof frame.type === 'string' && (frame.type.startsWith('screen.') || frame.type === 'event')) {
      if (frame.type === 'event' && this.config.hub_event_monitor) return;
      const scopedFrame = scopeResult(id, frame);
      if (frame.type === 'event' && frame.payload?.id) scopedFrame.payload.id = scoped(id, frame.payload.id);
      this.send(scopedFrame);
    }
  }

  async sources() {
    return { sources: await Promise.all([...this.registry.sources.values()].map(async (source) => {
      try {
        if (source.config.type === 'codex') await (await this.registry.codex(source.config.id).connection()).call('thread/loaded/list');
        else if (source.config.type === 'cmux-tui') await this.client(source.config.id).call('window.list', {});
        else await this.client(source.config.id).call('workspace.list', {});
        source.status = 'online'; delete source.error;
      } catch (error) {
        // A rate-limit response still confirms that classic cmux is running.
        if (source.config.type === 'cmux' && cmuxPollDelay(error) !== null) {
          source.status = 'online'; delete source.error;
          return this.registry.info(source);
        }
        source.status = 'offline'; source.error = source.config.type === 'codex'
          ? '未连接到 Codex 服务，请检查 Codex 是否已安装或桌面桥接是否启动'
          : (source.config.type === 'cmux' && cmuxProblem(error)) || error?.message || '无法连接，请检查终端是否在运行';
      }
      return this.registry.info(source);
    })) };
  }

  async dispatch(method, p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new RpcError('invalid_params', '无效请求');
    if (method === 'source.list') return this.sources();
    if (method === 'relay.info') {
      const info = { backend: 'hub', protocol_version: 1, sources: [...this.registry.sources.values()].map((s) => this.registry.info(s)) };
      const { source } = targetParams(p);
      if (!source) return info;
      const entry = this.registry.get(source);
      if (!['cmux', ...TERMINAL_TYPES].includes(entry.config.type)) return info;
      const limits = await this.client(source).call('relay.info', {});
      if (Number.isFinite(limits.max_message_bytes) && Number.isFinite(limits.max_upload_bytes)) {
        info.max_message_bytes = Math.min(32 * 1024 * 1024, limits.max_message_bytes);
        info.max_upload_bytes = limits.max_upload_bytes;
      }
      // Chunked uploads have no total size limit; only sources that take them say so.
      if (Number.isSafeInteger(limits.upload_chunk_bytes) && limits.upload_chunk_bytes > 0) info.upload_chunk_bytes = Math.min(limits.upload_chunk_bytes, 16 * 1024 * 1024);
      return info;
    }
    if (method === 'relay.snippets') return { snippets: this.config.snippets ?? [] };
    if (method === 'relay.diagnostics') { const result = await this.sources(); return { backend: 'hub', backend_ready: result.sources.some((s) => s.status === 'online'), ...result }; }
    if (method === 'host.battery') return { available: false };
    // A desktop app saying its person is at that computer (hub/presence.mjs).
    if (method === 'client.presence') { this.presence?.report(p); return { ok: true }; }
    if (method === 'file.upload') {
      const { source, params } = targetParams(p);
      if (!source) throw new RpcError('invalid_target', '上传前请选择终端来源');
      const entry = this.registry.get(source);
      if (entry.config.type === 'cmux') return this.client(source).call(method, params);
      if (!TERMINAL_TYPES.includes(entry.config.type)) throw new RpcError('invalid_source', '请从终端发送附件');
      await this.registry.surface(p);
      return super.dispatch(method, p);
    }
    if (method.startsWith('agent.')) {
      const source = this.registry.get(p.source_id);
      if (source.config.type !== 'codex') throw new RpcError('invalid_source', '请选择 Codex 来源');
      // Watch before the call: a resumed thread streams before its reply arrives.
      if (method === 'agent.unsubscribe') this.watchedThreads.delete(`${p.source_id}\n${p.thread_id}`);
      else this.watchThread(p.source_id, p.thread_id);
      const result = await this.registry.codex(p.source_id).dispatch(method, p);
      if (method !== 'agent.unsubscribe' && typeof result?.thread?.id === 'string') this.watchThread(p.source_id, result.thread.id);
      if (result?.thread) await this.originalTerminal(result.thread);
      for (const thread of result?.threads ?? []) delete thread.writerTarget;
      return result;
    }
    if (method === 'terminal.conversation.batch') return this.conversationBatch(p);
    // Folder sync (folder-sync.mjs): any folder of the owner's, named by its absolute path.
    if (method === 'sync.info') return syncInfo(null, { home: homedir() });
    if (method.startsWith('sync.')) {
      const { parts, trash } = syncDirectories(this.config.state_directory, 'owner');
      return syncDispatch(method, p, new SyncFolder({ root: await ownerSyncRoot(p.root), parts, trash }));
    }
    // A path as programs print it (absolute or ~/…), from the terminal's output.
    if ((method === 'project.read' || method === 'project.file.link') && typeof p.path === 'string' && (p.path.startsWith('/') || p.path.startsWith('~/'))) return this.projectFileAnywhere(method, p);
    if (method === 'project.file.link') return this.projectFileLink(p);
    // A relative path from the terminal's folder; one the program printed from a subfolder is found there too (share-files.mjs).
    if (method === 'project.read' && typeof p.path === 'string' && p.path && this.localProjectSource(p)) {
      if (p.path.length > 4096 || p.path.includes('\0')) throw new RpcError('invalid_params', '文件路径无效');
      const { root } = await this.dispatch('project.list', { source_id: p.source_id, workspace_id: p.workspace_id, surface_id: p.surface_id, path: '' });
      if (typeof root !== 'string' || !root.startsWith('/')) throw new RpcError('not_found', '终端没有提供项目目录');
      return readShareFile(root, p.path, { owner: true, folders: await this.agentFoldersOf(p) });
    }
    if (!READS.has(method) && !WRITES.has(method)) throw new RpcError('method_not_found', '统一网关不支持这个操作');
    if (method === 'window.list') {
      const lists = await Promise.all(this.terminals().map(async (source) => {
        const c = source.config;
        try {
          const result = await this.client(c.id).call('window.list', {});
          const windows = result.windows ?? [];
          if (!windows.length) return [{ id: scoped(c.id, 'default'), ref: c.name, source_id: c.id, access: c.access, key: false }];
          return windows.map((w) => ({ ...scopeResult(c.id, w, true), ref: `${c.name}${windows.length > 1 ? ` · ${w.ref ?? w.index + 1}` : ''}`, source_id: c.id, access: c.access, key: false }));
        } catch {
          if (c.type === 'cmux-tui') return [];
          try { await this.client(c.id).call('workspace.list', {}); return [{ id: scoped(c.id, 'default'), ref: c.name, source_id: c.id, access: c.access }]; } catch { return []; }
        }
      }));
      const nonEmptyFirst = lists.flat().sort((a, b) => Number((b.workspace_count ?? 1) > 0) - Number((a.workspace_count ?? 1) > 0));
      return { windows: nonEmptyFirst.map((w, index) => ({ ...w, index, key: index === 0 })) };
    }
    let { source: id, params } = targetParams(p);
    if (!id) {
      if (method === 'workspace.list') {
        const lists = await Promise.all(this.terminals().map(async (source) => {
          try { const result = await this.client(source.config.id).call(method, {}); return scopeResult(source.config.id, result).workspaces ?? []; } catch { return []; }
        }));
        return { workspaces: lists.flat() };
      }
      const sources = this.terminals();
      if (method === 'workspace.create' && sources.length === 1) id = sources[0].config.id;
      else throw new RpcError('invalid_target', '请先选择连接源');
    }
    const source = this.registry.get(id);
    const localTerminalSource = TERMINAL_TYPES.includes(source.config.type) || (source.config.type === 'cmux' && localConversationSource(source.config.url));
    if (method === 'terminal.conversation') {
      if (!localTerminalSource) return NO_CONVERSATION();
      if (!params.workspace_id || !params.surface_id) throw new RpcError('invalid_target', '请选择当前终端');
      source.conversationReader ??= new TerminalConversationReader({ codexHome: source.config.codex_home, claudeHome: source.config.claude_home });
      // The Claude Code running in the terminal names its own session; cmux's
      // binding can still name one the terminal left (claude-processes.mjs).
      source.claudeProcesses ??= new ClaudeProcesses({ claudeHome: source.config.claude_home });
      let binding = await source.claudeProcesses.binding(params.surface_id).catch(() => null);
      let info;
      if (!binding) {
        try { info = await this.resumeBinding(source, id, params.workspace_id, params.surface_id); }
        catch (error) {
          if (['method_not_found', 'not_supported', '-32601'].includes(String(error.code))) info = null;
          else throw error;
        }
        binding = info?.resume_binding;
      }
      // A shared window's Claude was started with a known session id instead of cmux's binding.
      if (!['codex', 'claude', 'antigravity'].includes(binding?.kind)) {
        // An Antigravity or unwrapped Codex CLI cmux did not bind is found from its own process.
        source.antigravityProcesses ??= new AntigravityProcesses();
        source.codexProcesses ??= new CodexProcesses();
        binding = await shareConversationBinding(this.config, id, params.workspace_id, params.surface_id)
          ?? await source.codexProcesses.binding(params.workspace_id, params.surface_id)
          ?? await source.antigravityProcesses.binding(params.workspace_id, params.surface_id) ?? binding;
      }
      try {
        let result = await source.conversationReader.read(binding, params);
        if (!result.available && source.config.type === 'cmux-tui') {
          result = await this.client(id).call('terminal.conversation', params).catch(() => result);
        }
        if (result.available && source.config.type === 'cmux' && source.config.access === 'control') {
          source.pasteCapability ??= this.client(id).call('system.capabilities', {}).then(r => (r.methods ?? []).includes('terminal.paste')).catch(() => false);
          if (await source.pasteCapability) result.input_method = 'terminal.paste';
        }
        return result;
      }
      catch (error) { if (error instanceof RpcError) throw error; throw new RpcError('conversation_unavailable', '对话记录暂时不可用，请稍后重试'); }
    }
    if (method === 'terminal.paste' && source.config.type !== 'cmux') throw new RpcError('method_not_found', '这个终端来源不支持此操作');
    if (['terminal.replay', 'terminal.scroll', 'surface.action', 'surface.snapshot'].includes(method) && !['cmux', 'cmux-tui'].includes(source.config.type)) throw new RpcError('method_not_found', '这个终端来源不支持此操作');
    if (method === 'terminal.viewport') {
      if (!['cmux', ...TERMINAL_TYPES].includes(source.config.type)) throw new RpcError('method_not_found', '这个终端来源不支持此操作');
      if (!params.workspace_id || !params.surface_id) throw new RpcError('invalid_target', '请选择当前终端');
      if (params.clear === true || params.viewport_columns !== undefined || params.viewport_rows !== undefined) {
        const baseClient = typeof params.client_id === 'string' && params.client_id.trim() ? params.client_id.trim().slice(0, 48) : 'panecast-phone';
        const clientId = `${baseClient}:${this.viewportSessionId}`;
        const generation = Number.isFinite(params.viewport_generation) ? Number(params.viewport_generation) : Date.now();
        const key = `${id}\n${params.surface_id}`;
        if (params.clear === true) this.phoneViewports.delete(key);
        else this.phoneViewports.set(key, { id, workspaceId: params.workspace_id, surfaceId: params.surface_id, clientId, generation });
        params = { ...params, client_id: clientId, viewport_generation: generation };
      }
    }
    if (method === 'surface.snapshot') return this.surfaceSnapshot(source, id, params);
    if (method === 'surface.action') {
      // Only naming a terminal: cmux's other tab actions close, move or create tabs.
      const rename = params.action === 'rename';
      if (!params.workspace_id || !params.surface_id || (!rename && params.action !== 'clear_name')
        || (rename && (typeof params.title !== 'string' || !params.title.trim() || params.title.length > 200))) throw new RpcError('invalid_params', '名称或目标无效');
      params = { workspace_id: params.workspace_id, surface_id: params.surface_id, action: params.action, ...(rename ? { title: params.title } : {}) };
    }
    if (method === 'terminal.paste') {
      // `submit_key: 'return'` pastes a message and submits it. Without one the
      // text is only pasted (multi-line input, Shift+Enter), so it may be just
      // whitespace such as "\n"; cmux submits unless told 'none'.
      const submit = params.submit_key === 'return';
      if (!params.workspace_id || !params.surface_id || typeof params.text !== 'string' || !params.text.length || params.text.length > 64_000
        || (submit ? !params.text.trim() : params.submit_key !== undefined)) throw new RpcError('invalid_params', '消息或目标无效');
      if (!submit) params.submit_key = 'none';
    }
    if (method === 'surface.input') {
      // Runs on the hub, next to the terminal: the phone or desktop pays one
      // network round trip for everything typed meanwhile, in order.
      const items = inputItems(params), client = this.client(id);
      // A terminal served in this process takes the whole batch (one tmux call per run).
      if (TERMINAL_TYPES.includes(source.config.type)) return client.call('surface.input', { workspace_id: params.workspace_id, surface_id: params.surface_id, items });
      return sendInputItems(items, { workspace_id: params.workspace_id, surface_id: params.surface_id }, (name, values) => client.call(name, values));
    }
    if (params.window_id === 'default') delete params.window_id;
    if (method === 'surface.unsubscribe') this.savedSubscriptions.get(id)?.delete(params.surface_id);
    if (method === 'terminal.replay' && source.config.type === 'cmux' && params.fields !== undefined) {
      // Classic cmux returns the full grid. cmux 2 handles the mode request directly.
      const { fields, ...request } = params;
      const full = await this.client(id).call(method, request);
      return scopeResult(id, fields === 'mode' ? replayMode(full) : full);
    }
    if (method === 'project.list' && source.config.type === 'cmux' && localConversationSource(source.config.url)) {
      try { return scopeResult(id, await this.client(id).call(method, params)); }
      catch (error) {
        const panelFile = await this.cmuxPanelFilePath(source, id, params.workspace_id, params.surface_id);
        if (!panelFile) throw error;
        const root = dirname(panelFile);
        return { root, ...(await listShareDirectory(root, params.path ?? '')) };
      }
    }
    const rawResult = await this.client(id).call(method, params);
    if (source.config.type === 'cmux' && method === 'surface.list' && Array.isArray(rawResult?.surfaces)
      && rawResult.surfaces.some((s) => ['filepreview', 'file_preview', 'markdown'].includes(String(s?.type ?? '').toLowerCase()) && !s.file_path)) {
      const files = await this.cmuxMobileFiles(source, id);
      if (files.size) {
        rawResult.surfaces = rawResult.surfaces.map((s) => {
          const filePath = files.get(`${params.workspace_id}\n${s?.id}`) ?? files.get(String(s?.id ?? ''));
          return filePath && !s.file_path ? { ...s, file_path: filePath } : s;
        });
      }
    }
    const result = scopeResult(id, rawResult);
    if (source.config.type === 'cmux' && method === 'surface.subscribe') {
      if (!this.savedSubscriptions.has(id)) this.savedSubscriptions.set(id, new Map());
      this.savedSubscriptions.get(id).set(params.surface_id, params);
    }
    if (method === 'workspace.list') {
      result.window_id = p.window_id ?? (result.window_id || scoped(id, 'default'));
      result.workspaces = (result.workspaces ?? []).map((w) => ({ ...w, source_id: id, access: source.config.access }));
    }
    return result;
  }

  /**
   * A download link for a file of a terminal's folder (project.list's root),
   * of any size the file relay takes, as a share's guests get for theirs:
   * project.read carries at most 4 MB in the reply. Only for terminals of this
   * computer, whose folder the hub reads itself.
   */
  /** The folders the agent in the request's terminal worked in, latest first (none when unknown). */
  async agentFoldersOf(p) {
    const { source: id, params } = targetParams(p);
    return id ? (await this.agentFolders(id, params.workspace_id, params.surface_id)).map((folder) => folder.path) : [];
  }

  /**
   * The folders the Claude Code or Codex in a terminal worked in, latest
   * first, with when each was last seen: a relative path it printed is
   * relative to one of them. Empty when the terminal runs no known agent.
   */
  async agentFolders(id, workspaceId, surfaceId) {
    try {
      const source = this.registry.get(id);
      const localTerminalSource = TERMINAL_TYPES.includes(source.config.type) || (source.config.type === 'cmux' && localConversationSource(source.config.url));
      if (!localTerminalSource || !workspaceId || !surfaceId) return [];
      source.conversationReader ??= new TerminalConversationReader({ codexHome: source.config.codex_home, claudeHome: source.config.claude_home });
      source.claudeProcesses ??= new ClaudeProcesses({ claudeHome: source.config.claude_home });
      let binding = await source.claudeProcesses.binding(surfaceId).catch(() => null);
      if (!binding) binding = (await this.resumeBinding(source, id, workspaceId, surfaceId).catch(() => null))?.resume_binding;
      if (!['codex', 'claude'].includes(binding?.kind)) {
        source.codexProcesses ??= new CodexProcesses();
        binding = await shareConversationBinding(this.config, id, workspaceId, surfaceId).catch(() => null)
          ?? await source.codexProcesses.binding(workspaceId, surfaceId).catch(() => null) ?? binding;
      }
      if (!['codex', 'claude'].includes(binding?.kind) || typeof binding.checkpoint_id !== 'string') return [];
      const file = await source.conversationReader.find(binding.kind, binding.checkpoint_id);
      return file ? await recentFolders(file) : [];
    } catch { return []; }
  }

  /** Whether the terminal's files are on this computer, where the hub reads them itself. */
  localProjectSource(p) {
    const { source: id } = targetParams(p);
    if (!id || !p.workspace_id || !p.surface_id) return false;
    const source = this.registry.sources.get(id);
    return Boolean(source && (TERMINAL_TYPES.includes(source.config.type) || (source.config.type === 'cmux' && localConversationSource(source.config.url))));
  }

  async projectFileLink(p) {
    if (!this.fileLinks) throw new RpcError('file_links_unavailable', '这台电脑没有配置中转服务器，不能发送文件');
    const { source: id } = targetParams(p);
    if (!id || !p.workspace_id || !p.surface_id) throw new RpcError('invalid_target', '请选择当前终端');
    const source = this.registry.get(id);
    if (!TERMINAL_TYPES.includes(source.config.type) && !(source.config.type === 'cmux' && localConversationSource(source.config.url))) {
      throw new RpcError('method_not_found', '这个终端来源不支持取文件');
    }
    if (typeof p.path !== 'string' || !p.path || p.path.startsWith('/') || p.path.length > 4096 || p.path.includes('\0')) throw new RpcError('invalid_params', '文件路径无效');
    const { root } = await this.dispatch('project.list', { source_id: p.source_id, workspace_id: p.workspace_id, surface_id: p.surface_id, path: '' });
    if (typeof root !== 'string' || !root.startsWith('/')) throw new RpcError('not_found', '终端没有提供项目目录');
    return this.fileLinks.link(root, p.path, { owner: true, folders: await this.agentFoldersOf(p) });
  }

  /**
   * project.read and project.file.link for a file named by its absolute path
   * (or ~/…), as a terminal prints it: the owner's desktop previews paths
   * clicked in the output, inside the terminal's folder or anywhere else on
   * the computer: the owner's terminals could print any file anyway. Only for
   * terminals of this computer, whose files the hub reads itself; guests never
   * get here (GuestSession refuses project.*).
   */
  async projectFileAnywhere(method, p) {
    const { source: id } = targetParams(p);
    if (!id || !p.workspace_id || !p.surface_id) throw new RpcError('invalid_target', '请选择当前终端');
    const source = this.registry.get(id);
    if (!TERMINAL_TYPES.includes(source.config.type) && !(source.config.type === 'cmux' && localConversationSource(source.config.url))) {
      throw new RpcError('method_not_found', '这个终端来源不支持取文件');
    }
    if (p.path.length > 4096 || p.path.includes('\0')) throw new RpcError('invalid_params', '文件路径无效');
    const path = resolve(p.path.startsWith('~/') ? join(homedir(), p.path.slice(2)) : p.path);
    // Every configured source is the owner's to control (registry.mjs); this stays a guard.
    if (source.config.access !== 'control') throw new RpcError('forbidden', '这个来源不能读取其他目录的文件');
    if (method === 'project.read') return readShareFile('/', path, { owner: true });
    if (!this.fileLinks) throw new RpcError('file_links_unavailable', '这台电脑没有配置中转服务器，不能发送文件');
    return this.fileLinks.link('/', path, { owner: true });
  }

  /**
   * Activity for many terminals in one request. Each entry is answered on its
   * own, so one unavailable transcript does not fail the rest.
   */
  async conversationBatch(p) {
    const requests = p.requests;
    if (!Array.isArray(requests) || requests.length > MAX_BATCH || requests.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) throw new RpcError('invalid_params', '无效请求');
    const results = new Array(requests.length); let next = 0;
    const worker = async () => {
      while (next < requests.length) {
        const index = next++;
        try { results[index] = { ok: true, result: await this.dispatch('terminal.conversation', { ...requests[index] }) }; }
        catch (error) { results[index] = { ok: false, error: { code: error.code ?? 'internal_error', message: error.message } }; }
      }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_PARALLEL, requests.length) }, worker));
    return { results };
  }

  /**
   * cmux's resume binding for a terminal, kept a few seconds per source (for
   * every connection): the desktop asks about each visible terminal about
   * once a second. Only answers are kept, never a failure.
   */
  async resumeBinding(source, id, workspaceId, surfaceId) {
    const cache = source.resumeBindings ??= new Map(), key = `${workspaceId}\n${surfaceId}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < RESUME_BINDING_TTL_MS) return hit.info;
    const info = await this.client(id).call('surface.resume.get', { workspace_id: workspaceId, surface_id: surfaceId });
    const now = Date.now();
    for (const [other, old] of cache) if (now - old.at >= RESUME_BINDING_TTL_MS) cache.delete(other);
    cache.set(key, { at: now, info });
    return info;
  }

  /**
   * File paths of open cmux `filePreview` and `markdown` panels, read from
   * `mobile.workspace.list` (which includes `file_path` where `surface.list`
   * omits it). Cached briefly so concurrent `surface.list` calls share one read.
   */
  async cmuxMobileFiles(source, id) {
    if (!localConversationSource(source.config.url)) return new Map();
    const now = Date.now();
    if (source.mobileFilesCache && now - source.mobileFilesCache.at < 1500) return source.mobileFilesCache.files;
    if (source.mobileFilesInFlight) return source.mobileFilesInFlight;
    const task = this.client(id).call('mobile.workspace.list', {}).then((res) => {
      const files = new Map();
      for (const ws of res?.workspaces ?? []) {
        for (const s of ws?.surfaces ?? []) {
          if (typeof s?.surface_id === 'string' && typeof s?.file_path === 'string' && s.file_path.startsWith('/')) {
            if (typeof ws.id === 'string') files.set(`${ws.id}\n${s.surface_id}`, s.file_path);
            files.set(s.surface_id, s.file_path);
          }
        }
      }
      source.mobileFilesCache = { at: Date.now(), files };
      return files;
    }).catch(() => new Map()).finally(() => { if (source.mobileFilesInFlight === task) source.mobileFilesInFlight = null; });
    source.mobileFilesInFlight = task;
    return task;
  }

  async cmuxPanelFilePath(source, id, workspaceId, surfaceId) {
    if (!workspaceId || !surfaceId) return null;
    const files = await this.cmuxMobileFiles(source, id);
    return files.get(`${workspaceId}\n${surfaceId}`) ?? files.get(surfaceId) ?? null;
  }

  /**
   * Renders a still image of a cmux panel or window:
   * - `browser`: `browser.screenshot` (renders even if the tab is unfocused)
   * - `filepreview` / `markdown`: reads the underlying file directly
   * - `terminal` / other: `window.screenshot` (captures composited Metal/Kitty inline graphics without Screen Recording prompts)
   */
  async surfaceSnapshot(source, id, params) {
    if (source.config.type === 'cmux' && !localConversationSource(source.config.url)) throw new RpcError('method_not_found', '远端 cmux 来源不支持截取面板画面');
    if (source.config.access !== 'control') throw new RpcError('forbidden', '只读来源不支持截取面板画面');
    if (!params.workspace_id || !params.surface_id) throw new RpcError('invalid_target', '请选择要查看的面板');
    const client = this.client(id);
    const listed = await client.call('surface.list', { workspace_id: params.workspace_id }).catch(() => ({ surfaces: [] }));
    const surface = (listed.surfaces ?? []).find((s) => s?.id === params.surface_id);
    if (source.config.type === 'cmux-tui') {
      const shot = await client.call('pane.screenshot', {
        workspace_id: params.workspace_id,
        surface_id: params.surface_id,
        ...(typeof surface?.pane_id === 'string' ? { pane_id: surface.pane_id } : {}),
      });
      if (typeof shot?.path !== 'string' || !shot.path.startsWith('/')) throw new RpcError('snapshot_failed', '未能截取 cmux 画面');
      try {
        const file = await readShareFile('/', shot.path, { owner: true });
        return { ...file, name: file.name || 'cmux-screen.png' };
      } finally {
        await unlink(shot.path).catch(() => {});
      }
    }
    const type = String(surface?.type ?? '').toLowerCase();
    if (type === 'browser') {
      const shot = await client.call('browser.screenshot', { workspace_id: params.workspace_id, surface_id: params.surface_id });
      if (typeof shot?.path === 'string' && shot.path.startsWith('/')) void unlink(shot.path).catch(() => {});
      if (typeof shot?.png_base64 !== 'string' || !shot.png_base64) throw new RpcError('snapshot_failed', '未能截取浏览器面板画面');
      return {
        name: `${String(surface?.title || 'browser').replace(/[/\\\0]/g, '_')}.png`,
        mime_type: 'image/png',
        size: Buffer.byteLength(shot.png_base64, 'base64'),
        data_base64: shot.png_base64,
      };
    }
    if (['filepreview', 'file_preview', 'markdown'].includes(type)) {
      const filePath = await this.cmuxPanelFilePath(source, id, params.workspace_id, params.surface_id);
      if (filePath) return readShareFile('/', filePath, { owner: true });
    }
    const windowArg = typeof params.window_id === 'string' && params.window_id && params.window_id !== 'default' ? { window: params.window_id } : {};
    const shot = await client.call('window.screenshot', { format: 'jpeg', quality: 0.82, max_width: 1440, ...windowArg });
    if (typeof shot?.path !== 'string' || !shot.path.startsWith('/')) throw new RpcError('snapshot_failed', '未能截取 cmux 窗口画面');
    try {
      const file = await readShareFile('/', shot.path, { owner: true });
      return { ...file, name: 'cmux-screen.jpg', ...(typeof shot.width === 'number' ? { width: shot.width } : {}), ...(typeof shot.height === 'number' ? { height: shot.height } : {}) };
    } finally {
      await unlink(shot.path).catch(() => {});
    }
  }

  terminals() { return [...this.registry.sources.values()].filter((s) => s.config.type !== 'codex'); }
  async originalTerminal(thread) {
    const target = thread.writerTarget;
    delete thread.writerTarget;
    if (!target) return;
    for (const source of this.terminals()) {
      const c = source.config;
      if (c.type !== target.backend || c.access !== 'control') continue;
      try {
        let workspaceId = target.workspaceId, surfaceId = target.surfaceId;
        if (target.backend === 'tmux') {
          const backend = this.registry.backend(c.id);
          const info = (await backend.tmux(['display-message', '-p', '-t', target.paneId, '#{socket_path}\t#{session_id}'])).trim().split('\t');
          const [actual, expected] = await Promise.all([realpath(info[0]), realpath(target.socketPath)]);
          if (actual !== expected) continue;
          workspaceId = info[1]; surfaceId = target.paneId;
          await backend.surface({ workspace_id: workspaceId, surface_id: surfaceId });
        } else {
          const result = await this.client(c.id).call('surface.list', { workspace_id: workspaceId });
          if (!(result.surfaces ?? []).some((surface) => surface.id === surfaceId)) continue;
        }
        thread.originalTerminal = { workspaceId: scoped(c.id, workspaceId), surfaceId: scoped(c.id, surfaceId), sourceName: c.name };
        return;
      } catch { /* Offer navigation only after verifying the authorized target. */ }
    }
  }
}

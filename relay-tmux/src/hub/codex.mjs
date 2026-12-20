import { RpcError } from '../tmux.mjs';
import { RpcPeer, localEndpoint } from './rpc.mjs';
import { homedir } from 'node:os';
import { join, basename, isAbsolute } from 'node:path';
import { stat, realpath, readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { mobileItem, mobileTurn } from './codex-history.mjs';
import { desktopParent } from './desktop-bridge.mjs';
import { activeWriterError, inspectThreadWriter } from './codex-writer.mjs';

const APPROVALS = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']);
const ACTIONS = new Set(['agent.threads', 'agent.read', 'agent.pending', 'agent.projects', 'agent.subscribe', 'agent.unsubscribe', 'agent.create', 'agent.resume', 'agent.fork', 'agent.rename', 'agent.archive', 'agent.send', 'agent.steer', 'agent.interrupt', 'agent.respond']);
const ALL_SOURCE_KINDS = ['cli', 'vscode', 'appServer', 'exec', 'unknown'];
const DESKTOP_SOURCE_KINDS = ['vscode', 'appServer'];
const DESKTOP_EXCLUDED_ORIGINATORS = ['acpmux', 'codex-tui', 'codex_exec'];
const text = (value, max = 100_000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new RpcError('invalid_params', '内容为空或过长');
  return value;
};
const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === 'EPERM'; }
};

export class CodexSource {
  constructor(config, emit, peerFactory = (options) => new RpcPeer(options), writerResolver = inspectThreadWriter) {
    this.config = config; this.emit = emit; this.peerFactory = peerFactory;
    this.pending = new Map(); this.subscribed = new Set(); this.freshThreads = new Map(); this.activeTurns = new Set();
    this.mode = config.mode === 'history' ? 'managed' : config.mode ?? 'attach';
    this.activeTransport = null;
    this.writerResolver = writerResolver; this.externalWriters = new Map();
    if (!['attach', 'managed'].includes(this.mode)) throw new Error('Codex mode must be attach or managed');
    if (config.url) localEndpoint(config.url);
  }

  codexHome() { return this.config.codex_home ?? join(homedir(), '.codex'); }
  desktopOnly() { return Boolean(this.config.desktop_app) && this.config.desktop_threads_only !== false; }

  async desktopSocketReady() {
    const c = this.config;
    if (!c.desktop_app || !c.socket) return false;
    let owner;
    try { owner = JSON.parse(await readFile(c.socket + '.lock', 'utf8')); } catch { return false; }
    if (!Number.isInteger(owner?.parent_pid) || owner.desktop_app !== c.desktop_app) return false;
    if (Number.isInteger(owner?.pid) && !pidAlive(owner.pid)) return false;
    return desktopParent(c.desktop_app, owner.parent_pid);
  }

  resetPeer() {
    this.peer?.close();
    this.peer = null;
    this.activeTransport = null;
    this.pending.clear();
    this.subscribed.clear();
    this.freshThreads.clear();
    this.activeTurns.clear();
  }

  managedTransport() {
    const c = this.config;
    return {
      command: c.fallback_executable ?? c.executable ?? 'codex',
      args: ['app-server', '--listen', 'stdio://'],
      env: {
        ...(c.codex_home ? { CODEX_HOME: c.codex_home } : {}),
        ...(c.desktop_app ? { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop' } : {}),
      },
    };
  }

  async connection() {
    const c = this.config;
    if (this.mode === 'attach' && c.desktop_app) {
      const ready = await this.desktopSocketReady();
      // Hand off cleanly between the background fallback server and the live desktop app socket.
      if (ready && this.peer && !this.peer.closed && this.activeTransport === 'fallback' && this.activeTurns.size === 0 && this.pending.size === 0) {
        this.resetPeer();
      } else if (!ready && this.peer && !this.peer.closed && this.activeTransport === 'attach') {
        this.resetPeer();
      }
      if (!this.peer || this.peer.closed) {
        if (ready) {
          this.peer = this.peerFactory({ socketPath: c.socket, codex: true });
          this.activeTransport = 'attach';
          this.pending.clear(); this.subscribed.clear(); this.freshThreads.clear(); this.activeTurns.clear();
          this.peer.onMessage((message) => this.onMessage(message));
          try {
            await this.peer.connect();
            return this.peer;
          } catch (error) {
            this.resetPeer();
            if (!c.fallback_managed || await this.desktopSocketReady()) throw error;
          }
        }
        if (!c.fallback_managed) {
          throw new RpcError('desktop_not_connected', '桌面 App 尚未通过桥接启动；当前入口不属于桌面任务服务');
        }
        this.peer = this.peerFactory({ ...this.managedTransport(), codex: true });
        this.activeTransport = 'fallback';
        this.pending.clear(); this.subscribed.clear(); this.freshThreads.clear(); this.activeTurns.clear();
        this.peer.onMessage((message) => this.onMessage(message));
      }
      await this.peer.connect();
      return this.peer;
    }

    if (!this.peer || this.peer.closed) {
      const transport = this.mode === 'attach'
        ? c.url ? { url: localEndpoint(c.url), token: c.token }
          : { socketPath: c.socket ?? join(this.codexHome(), 'app-server-control', 'app-server-control.sock') }
        : this.managedTransport();
      this.peer = this.peerFactory({ ...transport, codex: true });
      this.activeTransport = this.mode;
      this.pending.clear(); this.subscribed.clear(); this.freshThreads.clear(); this.activeTurns.clear();
      this.peer.onMessage((message) => this.onMessage(message));
    }
    await this.peer.connect();
    return this.peer;
  }

  onMessage(message) {
    if (typeof message.method !== 'string') return;
    if (message.method === 'panecast/disconnected') { this.pending.clear(); this.subscribed.clear(); this.freshThreads.clear(); this.activeTurns.clear(); }
    if (message.method === 'turn/started' && message.params?.turn?.id) this.activeTurns.add(String(message.params.turn.id));
    if (message.method === 'turn/completed' && message.params?.turn?.id) this.activeTurns.delete(String(message.params.turn.id));
    if (message.method === 'serverRequest/resolved') this.pending.delete(String(message.params?.requestId));
    if (message.id != null && typeof message.params?.threadId === 'string' && /^(item\/|tool\/)/.test(message.method)) {
      this.pending.set(String(message.id), { id: String(message.id), rpcId: message.id, method: message.method,
        params: message.params ?? {}, supported: APPROVALS.has(message.method) || message.method === 'tool/requestUserInput' });
    }
    // Forward conversation events only. Account/auth/config messages stay on the host.
    if (/^(thread\/|turn\/|item\/|serverRequest\/|panecast\/)/.test(message.method) || message.method === 'tool/requestUserInput') {
      const params = { ...message.params };
      if (params.item) { params.item = mobileItem(params.item); if (!params.item) return; }
      if (params.turn) params.turn = mobileTurn(params.turn);
      this.emit({ type: 'event', category: 'agent', name: message.method,
        payload: { ...params, source_id: this.config.id, ...(message.id != null ? { request_id: String(message.id) } : {}) } });
    }
  }

  async desktopGlobalState() {
    try {
      const raw = JSON.parse(await readFile(join(this.codexHome(), '.codex-global-state.json'), 'utf8'));
      const assignments = raw?.['thread-project-assignments'];
      const projectless = raw?.['projectless-thread-ids'];
      const hasMembership = (assignments && typeof assignments === 'object') || Array.isArray(projectless);
      const knownThreads = hasMembership
        ? new Set([
            ...Object.keys(assignments && typeof assignments === 'object' ? assignments : {}),
            ...(Array.isArray(projectless) ? projectless.filter((id) => typeof id === 'string') : []),
          ])
        : null;
      const localProjects = raw?.['local-projects'] && typeof raw['local-projects'] === 'object' ? raw['local-projects'] : {};
      const order = Array.isArray(raw?.['project-order']) ? raw['project-order'] : [];
      const orderedIds = [...new Set([...order, ...Object.keys(localProjects)])];
      const projects = [];
      for (const id of orderedIds) {
        const entry = localProjects[id];
        const roots = Array.isArray(entry?.rootPaths) ? entry.rootPaths : [];
        for (const cwd of roots) {
          if (typeof cwd === 'string' && isAbsolute(cwd)) {
            projects.push({ cwd, ...(typeof entry?.name === 'string' && entry.name.trim() ? { name: entry.name.trim() } : {}) });
          }
        }
      }
      return { knownThreads, projects };
    } catch {
      return null;
    }
  }

  sourceKinds() {
    if (Array.isArray(this.config.source_kinds) && this.config.source_kinds.length) return this.config.source_kinds;
    return this.desktopOnly() ? DESKTOP_SOURCE_KINDS : ALL_SOURCE_KINDS;
  }

  excludedOriginators() {
    if (Array.isArray(this.config.exclude_originators)) return new Set(this.config.exclude_originators);
    return new Set(this.desktopOnly() ? DESKTOP_EXCLUDED_ORIGINATORS : []);
  }

  matchesDesktopFilter(thread, loaded, globalState, excluded) {
    if (!thread || typeof thread.id !== 'string') return false;
    if (thread.originator && excluded.has(thread.originator)) return false;
    if (!this.desktopOnly()) return true;
    if (loaded.has(thread.id) || this.freshThreads.has(thread.id)) return true;
    if (thread.originator === 'Codex Desktop' || thread.originator === 'panecast' || thread.source === 'appServer') return true;
    return globalState?.knownThreads ? globalState.knownThreads.has(thread.id) : true;
  }

  async listThreads(peer, p = {}) {
    const wantArchived = p.archived === true;
    const desktopOnly = this.desktopOnly();
    const sourceKinds = this.sourceKinds();
    const excluded = this.excludedOriginators();
    const [loaded, globalState] = await Promise.all([
      this.loaded(peer),
      desktopOnly ? this.desktopGlobalState() : Promise.resolve(null),
    ]);
    const target = 40;
    const pageLimit = desktopOnly || excluded.size ? 100 : target;
    const maxPages = desktopOnly || excluded.size ? 3 : 1;
    const seen = new Set();
    const collected = [];
    let cursor = p.cursor ? text(p.cursor, 4096) : null;
    let nextCursor = null;

    for (let page = 0; page < maxPages && collected.length < target; page++) {
      const result = await peer.call('thread/list', {
        limit: pageLimit,
        sortKey: 'updated_at',
        archived: wantArchived,
        sourceKinds,
        modelProviders: [],
        useStateDbOnly: true,
        ...(cursor ? { cursor } : {}),
      });
      for (const thread of result.data ?? []) {
        if (!thread?.id || seen.has(thread.id)) continue;
        seen.add(thread.id);
        if (this.matchesDesktopFilter(thread, loaded, globalState, excluded)) {
          collected.push(thread);
        }
      }
      nextCursor = result.nextCursor ?? null;
      if (!nextCursor || (result.data ?? []).length === 0) break;
      cursor = nextCursor;
    }

    if (!p.cursor && !wantArchived) {
      for (const [id, fresh] of this.freshThreads) {
        if (!seen.has(id)) { seen.add(id); collected.unshift(fresh); }
      }
      for (const id of loaded) {
        if (seen.has(id)) continue;
        try {
          const { thread } = await peer.call('thread/read', { threadId: id });
          if (thread && !thread.archived && this.matchesDesktopFilter(thread, loaded, globalState, excluded)) {
            seen.add(id);
            collected.unshift(thread);
          }
        } catch {}
      }
    }

    const mapped = collected.map((thread) => this.thread(thread, loaded.has(thread.id)));
    if (!p.cursor) {
      const rank = (item) => (item.live && item.status?.type === 'active' ? 2 : item.live ? 1 : 0);
      mapped.sort((a, b) => rank(b) - rank(a));
    }
    return { threads: mapped, next_cursor: nextCursor };
  }

  async dispatch(method, p = {}) {
    if (!ACTIONS.has(method)) throw new RpcError('method_not_found', '不支持这个 Codex 操作');
    const peer = await this.connection();
    if (method === 'agent.projects') return { projects: await this.projects(peer) };
    if (method === 'agent.threads') return this.listThreads(peer, p);
    if (method === 'agent.create') {
      const projects = await this.projects(peer);
      const project = p.project_id ? projects.find((item) => item.id === p.project_id) : projects[0];
      if (!project) throw new RpcError('invalid_project', '请选择一个可用的项目目录');
      const result = await peer.call('thread/start', { cwd: project.cwd });
      this.subscribed.add(result.thread.id);
      this.freshThreads.set(result.thread.id, result.thread);
      if (typeof p.name === 'string' && p.name.trim()) {
        await peer.call('thread/name/set', { threadId: result.thread.id, name: text(p.name, 300) });
        result.thread.name = p.name.trim();
      }
      return { thread: this.thread(result.thread, true) };
    }
    if (method === 'agent.pending') return { requests: [...this.pending.values()].filter((r) => !p.thread_id || r.params.threadId === p.thread_id).map(({ rpcId, ...request }) => request) };
    if (method === 'agent.respond') return this.respond(peer, p);
    const threadId = text(p.thread_id, 200);
    if (method === 'agent.read') {
      let thread;
      try { ({ thread } = await peer.call('thread/read', { threadId })); }
      catch (error) {
        // A newly created thread has no persisted rollout until its first turn.
        if (this.freshThreads.has(threadId) && /no rollout found/i.test(error.message)) return { thread: this.thread(this.freshThreads.get(threadId), true), turns: [], next_cursor: null };
        throw error;
      }
      const live = (await this.loaded(peer)).has(threadId);
      await this.observeWriter(threadId, live);
      try {
        const limit = Number.isInteger(p.limit) ? Math.max(1, Math.min(20, p.limit)) : 5;
        const page = await peer.call('thread/turns/list', { threadId, limit, sortDirection: 'desc', itemsView: 'full', ...(p.cursor ? { cursor: text(p.cursor, 4096) } : {}) });
        this.freshThreads.delete(threadId);
        const active = live && thread.status?.type === 'active' ? (page.data ?? []).find((turn) => turn.status === 'inProgress')?.id ?? null : null;
        return { thread: this.thread(thread, live), turns: [...(page.data ?? [])].reverse().map(mobileTurn), next_cursor: page.nextCursor ?? null,
          ...(!p.cursor ? { active_turn_id: active } : {}) };
      } catch (error) {
        if (this.freshThreads.has(threadId) && /not materialized yet|before first user message/i.test(error.message)) return { thread: this.thread(thread, live), turns: [], next_cursor: null };
        if (!['-32601', 'method_not_found'].includes(error.code) || p.cursor) throw error;
        const legacy = await peer.call('thread/read', { threadId, includeTurns: true });
        return { thread: this.thread(legacy.thread, live), turns: (legacy.thread.turns ?? []).map(mobileTurn), next_cursor: null };
      }
    }
    if (method === 'agent.subscribe') {
      if (this.freshThreads.has(threadId)) return { thread: this.thread(this.freshThreads.get(threadId), true) };
      // Reading a saved ID must never load a second copy of a task running elsewhere.
      if (!(await this.loaded(peer)).has(threadId)) {
        const { thread } = await peer.call('thread/read', { threadId });
        return { thread: this.thread(thread, false) };
      }
      const result = await this.resume(peer, threadId);
      this.subscribed.add(threadId);
      return { thread: this.thread(result.thread, true) };
    }
    // The source connection is shared by phones; closing a view must not unsubscribe another phone.
    if (method === 'agent.unsubscribe') return {};
    if (method === 'agent.resume' || method === 'agent.fork') {
      const result = method === 'agent.fork' ? await peer.call('thread/fork', { threadId, excludeTurns: true }) : await this.resume(peer, threadId);
      this.externalWriters.delete(result.thread.id);
      this.subscribed.add(result.thread.id);
      return { thread: this.thread(result.thread, true) };
    }
    if (method === 'agent.rename') return peer.call('thread/name/set', { threadId, name: text(p.name, 300) });
    if (method === 'agent.archive') return peer.call('thread/archive', { threadId });
    if (!(await this.loaded(peer)).has(threadId)) throw new RpcError('thread_not_attached', '这里只读到了历史记录；请先在连接的桌面服务中打开这个会话，再刷新');
    if (method === 'agent.interrupt') return peer.call('turn/interrupt', { threadId, turnId: text(p.turn_id, 200) });
    if (!this.subscribed.has(threadId)) {
      await this.resume(peer, threadId);
      this.subscribed.add(threadId);
    }
    if (method === 'agent.send' || method === 'agent.steer') {
      const clientUserMessageId = p.client_message_id == null ? randomUUID() : text(p.client_message_id, 160);
      const input = [{ type: 'text', text: text(p.text) }];
      let result, mode = method === 'agent.steer' ? 'steer' : 'start';
      if (mode === 'steer') {
        try { result = await peer.call('turn/steer', { threadId, expectedTurnId: text(p.turn_id, 200), input, clientUserMessageId }); }
        catch (error) {
          // This explicit rejection guarantees that the input was not accepted.
          // A timeout or a different active turn must never trigger a resend.
          if (error.code === '-32600' && /expected active turn id|ExpectedTurnMismatch/.test(error.message)) throw new RpcError('turn_changed', '当前任务已切换，尚未追加；请刷新会话后再发送');
          if (error.code !== '-32600' || error.message !== 'no active turn to steer') throw error;
          mode = 'start'; result = await peer.call('turn/start', { threadId, input, clientUserMessageId });
        }
      } else result = await peer.call('turn/start', { threadId, input, clientUserMessageId });
      const startedTurnId = result.turnId ?? result.turn?.id;
      if (mode === 'start' && startedTurnId && (!result.turn?.status || result.turn.status === 'inProgress')) {
        this.activeTurns.add(String(startedTurnId));
      }
      return { ...result, delivery: { client_message_id: clientUserMessageId, turn_id: startedTurnId, state: 'accepted', mode } };
    }
  }

  async loaded(peer) { return new Set((await peer.call('thread/loaded/list')).data ?? []); }

  async observeWriter(threadId, live) {
    if (live) { this.externalWriters.delete(threadId); return; }
    try {
      const writer = await this.writerResolver(this.config, threadId);
      if (writer) this.externalWriters.set(threadId, writer); else this.externalWriters.delete(threadId);
    } catch { /* Discovery is optional; native resume still verifies ownership. */ }
  }

  async resume(peer, threadId) {
    if (this.subscribed.has(threadId) && (await this.loaded(peer)).has(threadId)) return peer.call('thread/read', { threadId });
    try {
      const result = await peer.call('thread/resume', { threadId, excludeTurns: true });
      this.externalWriters.delete(threadId); return result;
    } catch (error) {
      if (!activeWriterError(error)) throw error;
      // A concurrent request may have loaded it on this very service. Reuse
      // that session instead of claiming the file through another process.
      if ((await this.loaded(peer).catch(() => new Set())).has(threadId)) {
        try { return await peer.call('thread/resume', { threadId, excludeTurns: true }); }
        catch (retry) { if (!activeWriterError(retry)) throw retry; }
      }
      await this.observeWriter(threadId, false);
      if (!this.externalWriters.has(threadId)) this.externalWriters.set(threadId, { terminal: null });
      throw new RpcError('thread_owned_elsewhere', '这条对话仍由另一个 Codex 终端或服务打开。请去原终端继续，或关闭原会话后重试；也可以从历史新建。任务已完成时，原终端仍可能持有它。');
    }
  }

  async projects(peer) {
    const configured = Array.isArray(this.config.projects) ? this.config.projects : [];
    const candidates = [...configured, ...(this.config.cwd ? [{ cwd: this.config.cwd }] : [])];
    if (!configured.length) {
      if (this.desktopOnly()) {
        const globalState = await this.desktopGlobalState();
        for (const proj of globalState?.projects ?? []) candidates.push(proj);
      }
      const excluded = this.excludedOriginators();
      const page = await peer.call('thread/list', { limit: 100, sortKey: 'updated_at', archived: false, sourceKinds: this.sourceKinds(), modelProviders: [], useStateDbOnly: true });
      for (const thread of page.data ?? []) {
        if (thread?.cwd && (!thread.originator || !excluded.has(thread.originator))) candidates.push({ cwd: thread.cwd });
      }
      candidates.push({ cwd: homedir(), name: '个人目录' });
    }
    const paths = new Map();
    for (const candidate of candidates) {
      if (typeof candidate?.cwd !== 'string' || !isAbsolute(candidate.cwd)) continue;
      try {
        const cwd = await realpath(candidate.cwd);
        if (paths.has(cwd) || !(await stat(cwd)).isDirectory()) continue;
        paths.set(cwd, { id: createHash('sha256').update(cwd).digest('hex').slice(0,24), name: String(candidate.name ?? basename(cwd) ?? cwd), cwd });
      } catch { /* Only offer existing, reachable directories. */ }
      if (paths.size >= 30) break;
    }
    return [...paths.values()];
  }

  thread(thread, live = false) {
    return { id: thread.id, name: thread.name ?? thread.preview?.slice(0, 100) ?? thread.id,
      cwd: thread.cwd ?? '', updatedAt: thread.updatedAt, status: thread.status,
      live,
      ...(!live && this.externalWriters.has(thread.id) ? { writerState: 'other_process', writerTarget: this.externalWriters.get(thread.id).terminal } : {}),
      ...(thread.modelProvider ? { modelProvider: thread.modelProvider } : {}) };
  }

  respond(peer, p) {
    const request = this.pending.get(String(p.request_id));
    if (!request) throw new RpcError('request_resolved', '这个请求已处理或连接已变化，请刷新');
    if (request.params.threadId !== p.thread_id) throw new RpcError('invalid_target', '请求不属于这个会话');
    let result;
    if (APPROVALS.has(request.method)) {
      if (!['accept', 'decline', 'cancel'].includes(p.decision)) throw new RpcError('invalid_params', '无效的审批选择');
      result = { decision: p.decision };
    } else if (request.method === 'tool/requestUserInput') {
      const answers = {};
      for (const question of request.params.questions ?? []) {
        const answer = p.answers?.[question.id];
        if (!Array.isArray(answer) || answer.length < 1 || answer.length > 10) throw new RpcError('invalid_params', '请回答每一个问题');
        answers[question.id] = { answers: answer.map((a) => text(a, 10_000)) };
      }
      result = { answers };
    } else throw new RpcError('unsupported_request', '请在电脑上的 Codex 处理这个请求');
    peer.respond(request.rpcId, result); this.pending.delete(request.id);
    this.emit({ type: 'event', category: 'agent', name: 'serverRequest/resolved', payload: { source_id: this.config.id, threadId: p.thread_id, requestId: request.id } });
    return {};
  }

  close() { this.resetPeer(); }
}

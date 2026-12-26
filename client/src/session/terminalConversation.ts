import { RpcCallError } from '../protocol/connection';
import { agentItem } from './agentData';
import { itemText, type AgentItem } from './sourceStore';
import { describeError, type RpcChannel, type SendReceipt, type SurfaceTarget, type TerminalSession } from './terminalSession';
import { plainTerminalRows } from '../terminal/textTools';
import { terminalKey, type TerminalHead, type TerminalRepository } from './terminalRepository';
import { terminalDecision } from './terminalPrompt';
import { mergeTerminalItems } from './terminalMerge';

/**
 * A chat message sent from the phone, shown until the transcript echoes it.
 * `kind` records what the terminal was when it was sent: a bound conversation
 * echoes its messages; an ordinary shell (`terminal`) never does.
 */
export type TerminalChatSubmission = { id: string; text: string; status: 'sending' | SendReceipt['status']; at: number; base: number; message?: string; kind?: 'conversation' | 'terminal' };
export type TerminalConversationState = {
  target: SurfaceTarget | null; conversationId: string | null; generation: string; provider: string; name: string;
  available: boolean | null; items: AgentItem[]; revision: string | null; cursor: string | null; headSequence: number;
  loading: boolean; loadingOlder: boolean; active: boolean; error: string | null; historyError: string | null; blocked: boolean;
  branch: string | null;
  fromCache?: boolean;
  inputMethod?: 'terminal.paste';
  submissions: TerminalChatSubmission[]; output: string;
};
const same = (a: SurfaceTarget | null, b: SurfaceTarget | null) => a?.workspaceId === b?.workspaceId && a?.surfaceId === b?.surfaceId;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const optionalText = (value: unknown): string | null => typeof value === 'string' ? value : null;
const clean = (value: string) => value.replace(/\r\n/g, '\n').trim();
/** How long after a send the transcript is polled quickly for its echo. */
export const ECHO_WAIT_MS = 30_000;
/** An idle conversation that still has not echoed a message by now never will. */
export const ECHO_EXPIRY_MS = 10 * 60_000;
const FAST_POLL_MS = 1200, IDLE_POLL_MS = 5000;

/**
 * Which sent messages stay on screen. A conversation's message waits for its
 * transcript echo (an idle conversation gives up after ECHO_EXPIRY_MS). An
 * ordinary shell has no transcript: only its latest command stays, as the
 * heading of the output shown below it.
 */
export function settleSubmissions(submissions: readonly TerminalChatSubmission[], context: { conversation: boolean; items: readonly AgentItem[]; active: boolean; now: number }): TerminalChatSubmission[] {
  const matched = new Set<string>();
  const latestShell = context.conversation ? undefined : submissions.findLast(item => item.status !== 'sending')?.id;
  return submissions.filter(submission => {
    if (submission.status === 'sending') return true;
    if (!context.conversation) return submission.id === latestShell;
    // A shell command is not part of a transcript that appears later.
    if (submission.kind === 'terminal') return false;
    if (submission.status === 'not_sent') return true;
    const echo = context.items.find(item => !matched.has(item.id) && item.type === 'userMessage' && (item.sequence ?? 0) >= submission.base && clean(itemText(item)) === clean(submission.text));
    if (echo) { matched.add(echo.id); return false; }
    return context.active || context.now - submission.at < ECHO_EXPIRY_MS;
  });
}

const initial = (target: SurfaceTarget | null): TerminalConversationState => ({ target, conversationId: null, generation: '', provider: 'terminal', name: '终端输出', available: null,
  items: [], revision: null, cursor: null, headSequence: 0, loading: false, loadingOlder: false, active: false, error: null, historyError: null, blocked: false, branch: null, submissions: [], output: '' });

export { mergeTerminalItems } from './terminalMerge';

export class TerminalConversationStore {
  private state: TerminalConversationState;
  private listeners = new Set<() => void>();
  private disposers: (() => void)[] = [];
  private active = false;
  private disposed = false;
  private generation = 0;
  private serial = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private head: Promise<void> | null = null;
  private older: Promise<void> | null = null;
  private fallbackBaseline: readonly string[] | null = null;
  private historyStarted = false;
  private historyVersion = 0;
  private memory = new Map<string, { state: TerminalConversationState; historyStarted: boolean }>();

  constructor(private channel: RpcChannel, private terminal: TerminalSession, private repository?: TerminalRepository) {
    this.state = this.cachedState(terminal.getState().target);
    void this.restoreCached();
    this.disposers.push(terminal.subscribe(() => this.terminalChanged()), channel.onStatus(status => {
      if (status.state === 'open' && this.active) void this.refresh();
      else if (status.state !== 'open') {
        this.generation++; this.head = this.older = null;
        this.update({ loading: false, loadingOlder: false, active: false });
      }
    }));
  }
  getState = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private update(patch: Partial<TerminalConversationState>) {
    if (this.disposed) return;
    if (Object.entries(patch).every(([key, value]) => this.state[key as keyof TerminalConversationState] === value)) return;
    this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener();
  }
  start() { if (this.active) return; this.active = true; this.terminal.resumeLive(); this.terminalChanged(); this.repository?.setViewing(this.state.target); void this.restoreCached(); void this.refresh(); }
  stop() { this.remember(); if (this.state.target && this.repository?.isViewing(this.state.target)) this.repository.setViewing(null); this.active = false; this.generation++; this.head = this.older = null; if (this.timer) clearTimeout(this.timer); this.timer = null; this.update({ loading: false, loadingOlder: false }); }
  dispose() { this.stop(); this.disposed = true; this.disposers.forEach(dispose => dispose()); this.listeners.clear(); }
  private remember() {
    if (!this.state.target || this.state.available !== true || this.state.blocked) return;
    const key = terminalKey(this.state.target); this.memory.delete(key);
    // Very large paged histories fall back to the bounded persistent head.
    if (this.state.items.length > 400) return;
    this.memory.set(key, { state: this.state, historyStarted: this.historyStarted });
    while (this.memory.size > 8) this.memory.delete(this.memory.keys().next().value!);
  }
  private fromHead(target: SurfaceTarget, raw: TerminalHead): TerminalConversationState {
    return { ...initial(target), available: true, fromCache: true, conversationId: optionalText(raw.conversation_id), generation: optionalText(raw.generation) ?? '',
      provider: optionalText(raw.provider) ?? 'terminal', name: optionalText(raw.name) ?? '终端输出', revision: optionalText(raw.revision), branch: optionalText(raw.branch),
      cursor: optionalText(raw.next_cursor), headSequence: typeof raw.head_sequence === 'number' ? raw.head_sequence : 0,
      items: Array.isArray(raw.items) ? raw.items.map(agentItem).filter((item): item is AgentItem => item !== null) : [] };
  }
  private cachedState(target: SurfaceTarget | null): TerminalConversationState {
    if (!target) return initial(null);
    const memory = this.memory.get(terminalKey(target));
    if (memory) { this.historyStarted = memory.historyStarted; return { ...memory.state, active: false, loading: false, loadingOlder: false, fromCache: true, error: null, historyError: null }; }
    const head = this.repository?.peek(target);
    return head?.available === true ? this.fromHead(target, head) : initial(target);
  }
  private async restoreCached() {
    const target = this.state.target, generation = this.generation;
    if (!target || this.state.available !== null || !this.repository) return;
    const head = await this.repository.restore(target);
    if (head && generation === this.generation && !this.disposed && this.state.available === null) this.update(this.fromHead(target, head));
  }
  private terminalChanged() {
    const current = this.terminal.getState();
    if (!same(current.target, this.state.target)) {
      this.remember();
      this.generation++; this.head = this.older = null; this.fallbackBaseline = null; this.historyStarted = false; this.update(this.cachedState(current.target));
      if (this.active) this.repository?.setViewing(current.target);
      void this.restoreCached();
      if (this.active) void this.refresh();
      return;
    }
    if (this.active && this.state.available === false && !this.state.blocked) {
      const rows = plainTerminalRows(current.screen.rows);
      let start = 0;
      if (this.fallbackBaseline) {
        // An ordinary shell appends output; keep the portion after the prior
        // screen prefix together instead of labelling it as an AI response.
        while (start < Math.min(rows.length, this.fallbackBaseline.length) && rows[start] === this.fallbackBaseline[start]) start++;
      }
      const output = rows.slice(start).join('\n').trim();
      if (output !== this.state.output) this.update({ output });
    }
  }
  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    if (this.active && !this.disposed) this.timer = setTimeout(() => { this.timer = null; void this.refresh(); }, this.pollDelay());
  }
  /** Quick polls only while a reply or a message's echo is due. */
  private pollDelay(): number {
    const now = Date.now();
    const awaiting = this.state.submissions.some(item => item.status === 'sending'
      || (this.state.available !== false && item.kind !== 'terminal' && item.status !== 'not_sent' && now - item.at < ECHO_WAIT_MS));
    return this.state.active || awaiting ? FAST_POLL_MS : IDLE_POLL_MS;
  }
  refresh(): Promise<void> {
    if (this.head) return this.head;
    const target = this.state.target;
    if (!this.active || !target || !this.channel.isOpen || this.disposed) return Promise.resolve();
    const generation = this.generation;
    if (this.state.available === null) this.update({ loading: true });
    const task = this.read(target, generation, null).finally(() => {
      if (this.head === task) this.head = null;
      if (generation === this.generation) this.schedule();
    });
    this.head = task; return task;
  }
  loadOlder(): Promise<void> {
    if (this.older) return this.older;
    const target = this.state.target, cursor = this.state.cursor;
    if (!this.active || !target || !cursor || !this.channel.isOpen || this.disposed) return Promise.resolve();
    const generation = this.generation; this.historyStarted = true; this.update({ loadingOlder: true, historyError: null });
    const task = this.read(target, generation, cursor).finally(() => { if (this.older === task) this.older = null; });
    this.older = task; return task;
  }
  private async read(target: SurfaceTarget, generation: number, cursor: string | null) {
    const historyVersion = this.historyVersion;
    try {
      const raw = record(await (!cursor && this.repository ? this.repository.readHead(target, true) : this.channel.call('terminal.conversation', { workspace_id: target.workspaceId, surface_id: target.surfaceId, limit: 80,
        ...(cursor ? { cursor } : { ...(this.state.revision ? { revision: this.state.revision } : {}), ...(this.state.branch ? { branch: this.state.branch } : {}) }) }, 15000)));
      if (generation !== this.generation || this.disposed || !same(target, this.state.target)) return;
      if (cursor && historyVersion !== this.historyVersion) return;
      const id = optionalText(raw.conversation_id), epoch = optionalText(raw.generation) ?? '';
      if (cursor && (id !== this.state.conversationId || epoch !== this.state.generation)) { this.update({ loadingOlder: false }); return; }
      const changed = raw.reset === true || id !== this.state.conversationId || Boolean(epoch && this.state.generation && epoch !== this.state.generation);
      if (changed) { this.historyVersion++; this.historyStarted = false; this.older = null; }
      // Compared with what this page shows, not with `raw.unchanged`: the sidebar
      // shares the repository and may have read the newer head first.
      const unchanged = !cursor && !changed && (raw.revision ? raw.revision === this.state.revision : raw.unchanged === true);
      const parsed = !unchanged && Array.isArray(raw.items) ? raw.items.map(agentItem).filter((item): item is AgentItem => item !== null) : [];
      const items = raw.available !== true ? [] : unchanged ? this.state.items : mergeTerminalItems(changed ? [] : this.state.items, parsed);
      const submissions = settleSubmissions(changed && this.state.conversationId && id !== this.state.conversationId ? [] : this.state.submissions,
        { conversation: raw.available === true, items, active: !cursor ? raw.active === true : this.state.active, now: Date.now() });
      this.update({ conversationId: id, generation: epoch, provider: optionalText(raw.provider) ?? 'terminal', name: optionalText(raw.name) ?? '终端输出',
        inputMethod: raw.input_method === 'terminal.paste' ? 'terminal.paste' : undefined,
        available: raw.available === true, items, submissions: submissions.length === this.state.submissions.length ? this.state.submissions : submissions, fromCache: false, loading: false, loadingOlder: cursor || changed ? false : this.state.loadingOlder, error: null, blocked: false,
        ...(!cursor ? { revision: optionalText(raw.revision), branch: optionalText(raw.branch), active: raw.active === true, headSequence: typeof raw.head_sequence === 'number' ? raw.head_sequence : this.state.headSequence } : {}),
        ...(raw.available !== true ? { cursor: null } : !unchanged && (cursor || changed || !this.historyStarted) ? { cursor: optionalText(raw.next_cursor) } : {}) });
      this.terminalChanged();
    } catch (error) {
      if (generation !== this.generation || this.disposed) return;
      const code = error instanceof RpcCallError ? error.code : '';
      const unsupported = ['method_not_found', '-32601'].includes(code);
      const blocked = ['source_revoked', 'invalid_target', 'read_only'].includes(code);
      if (blocked || /^conversation_/.test(code)) this.memory.delete(terminalKey(target));
      if (cursor) { this.update({ loadingOlder: false, historyError: describeError(error) }); return; }
      this.update({ loading: false, loadingOlder: false, active: false, error: unsupported ? null : describeError(error), blocked,
        ...(unsupported ? { available: false, provider: 'terminal', name: '终端输出' } : {}),
        ...(blocked || /^conversation_/.test(code) ? { items: [], available: false } : {}) });
      if (unsupported) this.terminalChanged();
    }
  }
  async send(text: string, { cmuxChat = false } = {}): Promise<SendReceipt> {
    const pause = this.channel.accessMessage;
    if (pause) return { status: 'not_sent', message: pause + '未发送，草稿已保留。' };
    const target = this.state.target, current = this.terminal.getState().target;
    if (!text.trim()) return { status: 'not_sent', message: '请输入消息' };
    if (!cmuxChat && /[\r\n]/.test(text) && this.state.inputMethod !== 'terminal.paste') {
      // Only a bound conversation on an older computer gains multi-line sends by updating.
      return { status: 'not_sent', message: this.state.available === true
        ? '电脑上的 Panecast 版本较旧，还不能发多行消息。可以合成一行发送，或更新电脑端；草稿已保留'
        : '这个终端一次只能发一行。请去掉换行后发送，或分几次发送；草稿已保留' };
    }
    const screen = this.terminal.getState();
    if (!cmuxChat && !screen.fromCache && terminalDecision(plainTerminalRows(screen.screen.rows))) return { status: 'not_sent', message: '终端正在等待选择，请先使用上方的提问卡片；草稿已保留' };
    if (!target || !same(target, current) || this.state.blocked) return { status: 'not_sent', message: '终端已切换，草稿已保留' };
    const selection = this.terminal.selectionVersion;
    const id = `terminal-input:${Date.now()}:${++this.serial}`;
    const shell = this.state.available === false;
    const submission: TerminalChatSubmission = { id, text, at: Date.now(), base: this.state.headSequence, status: 'sending', kind: shell ? 'terminal' : 'conversation' };
    if (shell) this.fallbackBaseline = plainTerminalRows(this.terminal.getState().screen.rows);
    // A retry replaces the failed bubble; in a shell the new command starts fresh output.
    const kept = this.state.submissions.filter(item => item.status !== 'not_sent' && !(shell && item.status !== 'sending'));
    this.update({ submissions: [...kept, submission].slice(-40), ...(shell ? { output: '' } : {}) });
    const receipt = await this.terminal.submitLine(text, { paste: this.state.inputMethod === 'terminal.paste', cmuxChat });
    this.repository?.invalidate(target);
    if (!this.disposed && selection === this.terminal.selectionVersion && same(target, this.state.target)) {
      this.update({ submissions: this.state.submissions.map(item => item.id === id ? { ...item, status: receipt.status, message: receipt.message } : item) });
      if (this.active) void this.refresh();
    }
    return receipt;
  }
}

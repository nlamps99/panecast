import { DemoChannel } from '../demo/demoChannel';
import { forgetInputs } from '../input/library';
import { forgetConversations } from '../session/conversationCache';
import { keyboardProfiles } from '../input/keyboardProfiles';
import { parsePairingUrl } from '../protocol/pairing';
import { isShareKey } from '../protocol/shareKey';
import { forgetInbox, inboxStorageKey } from '../session/inboxPersistence';
import { InboxStore } from '../session/inboxStore';
import { TerminalSession, type RpcChannel, type StatusSource, type SurfaceTarget } from '../session/terminalSession';
import { WorkspaceStore, forgetWorkspaceCache } from '../session/workspaceStore';
import {
  EMPTY_COMPUTER_LIST,
  removeComputer,
  renameComputer,
  selectedComputer,
  upsertComputer,
  type ComputerList,
  type StoredComputer,
  type TransportPreference,
} from './computers';
import { createComputerChannel, PairingError, registerComputer, sharedWindow, type ComputerChannel } from './connect';
import { loadComputers, saveComputers, storageSupported } from './pairingStorage';
import { getPrefs } from './prefs';
import { sessionMemory, surfaceMemoryKey } from './sessionMemory';
import { isTerminalSurface, listSurfaces } from '../session/surfaces';
import { RpcCallError } from '../protocol/connection';
import { AccountError, accountRequest, accountServer, type AccountComputer, type AccountSession } from '../account/api';
import { loadAccount, saveAccount, signIn } from '../account/store';
import { desktopBridge } from '../platform/desktop';
import { moveComputers, movedBroker } from './brokerMove';
import { TerminalActivityStore, type ActivityTarget } from '../session/terminalActivity';
import { TerminalRepository, terminalCaches, forgetTerminalCaches } from '../session/terminalRepository';
import { watchDesktopLifecycle, type WakeReason } from './desktopLifecycle';
import { folderSync } from '../sync/store';

export { PairingError } from './connect';

const PHONE_CACHE_LIMITS = { entries: 32, bytes: 12 * 1024 * 1024 };
/** How long the phone keeps the other computers' connections after going to the background. */
const WATCH_SLEEP_GRACE_MS = 30_000;

/** Everything that exists while connected to one Mac (or the demo). */
export type Machine = {
  mode: 'relay' | 'demo';
  /** The stored computer in relay mode; null in the demo. */
  computer: StoredComputer | null;
  channel: RpcChannel & StatusSource;
  session: TerminalSession;
  workspaces: WorkspaceStore;
  inbox: InboxStore;
  activity?: TerminalActivityStore;
  terminalRepository?: TerminalRepository;
};

/**
 * Another paired computer the app stays connected to only for its
 * notifications and terminal status (see `AppStore.watchedInboxes`).
 */
/** `workspaces`: the desktop's sidebar lists every computer's workspaces (desktop watches only). */
export type InboxWatch = { computer: StoredComputer; preference: TransportPreference; channel: ComputerChannel; inbox: InboxStore; activity: TerminalActivityStore; workspaces?: WorkspaceStore; repository?: TerminalRepository };

export type AppStoreState = {
  /** `loading` until SecureStore has been read. */
  phase: 'loading' | 'unpaired' | 'ready';
  computers: ComputerList;
  machine: Machine | null;
  account: AccountSession | null;
  accountError: string | null;
  /** Why the account was signed out without the user asking (its session expired or was revoked). Shown until dismissed. */
  signedOut?: string | null;
};

function log(message: string) {
  if (__DEV__) console.log(`[relay] ${message}`);
}

function isComputerChannel(channel: unknown): channel is ComputerChannel {
  return typeof channel === 'object' && channel !== null && 'stop' in channel && 'wake' in channel;
}

/**
 * App-wide pairing and connection state. One instance (`appStore`); React
 * reads it with `useSyncExternalStore`. Exported for tests.
 */
export class AppStore {
  private state: AppStoreState = { phase: 'loading', computers: EMPTY_COMPUTER_LIST, machine: null, account: null, accountError: null };
  private listeners = new Set<() => void>();
  private loaded = false;
  private machineObservers: (() => void)[] = [];
  private restoreNavigation: string | null = null;
  private accountRefresh: Promise<void> | null = null;
  private accountGeneration = 0;
  private computerWrites: Promise<void> = Promise.resolve();
  private watches = new Map<string, InboxWatch>();
  /** `watches` as one array that changes only when they do, for `useSyncExternalStore`. */
  private watchList: readonly InboxWatch[] = [];
  /** The phone app is in the background: no connections to the other computers. */
  private asleep = false;
  /** Until it fires, a trip to the background (a system dialog, a picker) keeps them. */
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  /** A switch under way, so a second tap on the same computer does not connect again. */
  private selecting: { computerId: string; done: Promise<void> } | null = null;
  /** Connections of their own for folder sync, to computers neither selected nor watched (shared windows). */
  private syncChannels = new Map<string, ComputerChannel>();
  /** Desktop: the computer left by a switch, whose connection its watch takes back (syncWatches). */
  private spare: { computer: StoredComputer; preference: TransportPreference; channel: ComputerChannel } | null = null;
  private stopLifecycle: (() => void) | null = null;
  private windowHidden = false;
  private keptAwake: boolean | null = null;

  getState = (): AppStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    await sessionMemory.load();
    let computers = EMPTY_COMPUTER_LIST;
    try {
      computers = await loadComputers();
    } catch (error) {
      log(`could not read computers: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const account = await loadAccount();
      this.setState({ ...this.state, account });
      computers = { ...computers, computers: computers.computers.filter((c) => !c.accountId || (c.accountId === account?.user.id && c.broker.token === account?.token)) };
    } catch {
      computers = { ...computers, computers: computers.computers.filter((c) => !c.accountId) };
      this.setState({ ...this.state, accountError: '无法读取登录信息，请重新登录。' });
    }
    this.connect(computers);
    if (this.state.account) void this.refreshAccount().catch(() => {});
    void this.followBrokerMoves().catch(() => {});
    // A desktop window that is hidden or that slept gets no `AppState`
    // change; check the connections when it comes back instead.
    if (desktopBridge() && !this.stopLifecycle) {
      this.stopLifecycle = watchDesktopLifecycle({ onWake: (reason) => this.wake(reason), onHidden: (hidden) => this.setWindowHidden(hidden) });
    }
    // Folder sync runs in the desktop app, over these connections.
    if (desktopBridge()) {
      void folderSync.attach({
        channel: (id) => this.syncChannel(id),
        release: (id) => this.releaseSyncChannel(id),
        computer: (id) => this.state.computers.computers.find((c) => c.id === id),
      });
    }
  }

  /** Moves stored computers (and the account) to the address their broker now reports. */
  private async followBrokerMoves(): Promise<void> {
    const servers = [...new Set(this.state.computers.computers.map((c) => c.broker.serverUrl))];
    for (const from of servers) {
      const to = await movedBroker(from);
      if (!to) continue;
      const computers = moveComputers(this.state.computers, from, to);
      if (computers === this.state.computers) continue;
      log(`broker moved: ${from} -> ${to}`);
      await this.persistComputers(computers);
      const account = this.state.account;
      if (account && account.serverUrl.replace(/\/+$/, '') === from.replace(/\/+$/, '')) {
        const moved = { ...account, serverUrl: to };
        await saveAccount(moved);
        this.setState({ ...this.state, account: moved });
      }
      // The old address still forwards, so only the open connection is redone, once.
      const selected = this.state.machine?.computer;
      if (selected && selected.broker.serverUrl === from) this.connect(computers);
      else this.setState({ ...this.state, computers });
    }
  }

  /** Pairs with the computer described by a scanned `cmux://pair?...` URL, or opens a shared-window key, and switches to it. */
  async pair(rawUrl: string): Promise<void> {
    if (!storageSupported) throw new PairingError('请使用 Panecast 手机或桌面 App 连接电脑。');
    if (isShareKey(rawUrl)) {
      const computer = sharedWindow(rawUrl);
      const { list: computers } = upsertComputer(this.state.computers, computer);
      await this.persistComputers(computers);
      this.connect(computers);
      return;
    }
    const parsed = parsePairingUrl(rawUrl);
    if (!parsed.ok) {
      throw new PairingError(
        parsed.error.kind === 'missing_field'
          ? `二维码缺少 ${parsed.error.field} 字段，请在电脑上重新生成。`
          : '这不是 Panecast 的配对二维码。',
      );
    }
    const account = this.state.account;
    if (account && accountServer(parsed.payload.serverUrl) === account.serverUrl) {
      await accountRequest(account.serverUrl, 'computers', 'POST', { relay_id: parsed.payload.relayId, pairing_code: parsed.payload.pairingCode }, account.token);
      this.invalidateAccountRefresh();
      await this.refreshAccount();
      const computer = this.state.computers.computers.find((c) => c.accountId === account.user.id && c.broker.relayId === parsed.payload.relayId);
      if (computer) await this.select(computer.id);
      return;
    }
    const registered = await registerComputer(parsed.payload);
    // Re-pairing the same relay replaces its credentials but keeps its id and name.
    const { list: computers } = upsertComputer(this.state.computers, registered);
    await this.persistComputers(computers);
    this.connect(computers);
  }

  /**
   * Forgets a computer on this phone; its broker entry stays until revoked
   * there. Removing the current one switches to the next paired computer, or
   * to the pairing screen when none is left. The demo stays the demo.
   */
  async remove(computerId: string): Promise<void> {
    const removed = this.state.computers.computers.find((c) => c.id === computerId);
    if (removed?.accountId) {
      const account = this.requireAccount();
      this.invalidateAccountRefresh();
      await accountRequest(account.serverUrl, `computers?relay_id=${encodeURIComponent(removed.broker.relayId)}`, 'DELETE', undefined, account.token);
    }
    const computers = removeComputer(this.state.computers, computerId);
    if (computers === this.state.computers) return;
    await this.persistComputers(computers);
    if (this.state.machine?.computer?.id === computerId) this.connect(computers);
    else this.setState({ ...this.state, computers });
    void forgetInbox(inboxStorageKey(computerId));
    void forgetInputs(computerId).catch(() => {});
    void forgetConversations(computerId).catch(() => {});
    void forgetTerminalCaches(computerId); void forgetWorkspaceCache(computerId);
    sessionMemory.forgetComputer(computerId);
    void keyboardProfiles().forgetComputer(computerId);
    void folderSync.forgetComputer(computerId);
  }

  /**
   * A connection to a paired computer for folder sync (sync/store.ts): the
   * selected computer's, an inbox watch's, or one of its own for a shared
   * window nobody watches. Null for a computer no longer paired.
   */
  syncChannel(computerId: string): RpcChannel | null {
    const machine = this.state.machine;
    if (machine?.computer?.id === computerId) return machine.channel;
    const watch = this.watches.get(computerId);
    if (watch) return watch.channel;
    let own = this.syncChannels.get(computerId);
    if (!own) {
      const computer = this.state.computers.computers.find((c) => c.id === computerId);
      if (!computer || this.state.phase === 'loading') return null;
      own = createComputerChannel(computer, this.state.computers.transport?.[computerId] ?? 'auto', (message) => log(`[sync ${computer.name}] ${message}`)) ?? undefined;
      if (!own) return null;
      this.syncChannels.set(computerId, own);
      own.start();
    }
    return own;
  }

  /** Drops folder sync's own connection to a computer once no pair needs it. */
  releaseSyncChannel(computerId: string): void {
    const own = this.syncChannels.get(computerId);
    if (!own) return;
    own.stop();
    this.syncChannels.delete(computerId);
  }

  /** Forgets the current computer. */
  async unpair(): Promise<void> {
    const current = this.state.machine?.computer;
    if (current) await this.remove(current.id);
  }

  /** Renames a computer; a blank name falls back to its relay id. The connection is untouched. */
  async rename(computerId: string, name: string): Promise<void> {
    const old = this.state.computers.computers.find((c) => c.id === computerId);
    if (old?.accountId) {
      const account = this.requireAccount();
      this.invalidateAccountRefresh();
      await accountRequest(account.serverUrl, `computers?relay_id=${encodeURIComponent(old.broker.relayId)}`, 'PATCH', { name: name.trim() || old.broker.relayId }, account.token);
    }
    const computers = renameComputer(this.state.computers, computerId, name);
    await this.persistComputers(computers);
    const renamed = computers.computers.find((c) => c.id === computerId);
    const machine = this.state.machine;
    this.setState({
      ...this.state,
      computers,
      machine: machine && renamed && machine.computer?.id === computerId ? { ...machine, computer: renamed } : machine,
    });
  }

  /**
   * Switches to another paired computer (also from the demo). By default the
   * app then goes back to the terminal last open there, as on launch;
   * `stay` keeps the person on the page they switched from (the computer bar
   * on the workspace list).
   */
  /** `target`: the terminal to open there (openOnComputer), instead of the last one, so that one is not read first. */
  async select(computerId: string, { stay = false, target }: { stay?: boolean; target?: SurfaceTarget } = {}): Promise<void> {
    if (this.state.machine?.computer?.id === computerId) return;
    if (!this.state.computers.computers.some((c) => c.id === computerId)) return;
    if (this.selecting?.computerId === computerId) return this.selecting.done;
    const computers: ComputerList = { ...this.state.computers, selectedId: computerId };
    const done = this.persistComputers(computers).then(() => {
      this.connect(computers, target);
      if (stay) this.restoreNavigation = null;
    });
    this.selecting = { computerId, done };
    try {
      await done;
    } finally {
      if (this.selecting?.done === done) this.selecting = null;
    }
  }

  /** Sets how to reach a computer (auto / broker / LAN); reconnects if it is the current one. */
  async setTransport(computerId: string, preference: TransportPreference): Promise<void> {
    const computers: ComputerList = {
      ...this.state.computers,
      transport: { ...this.state.computers.transport, [computerId]: preference },
    };
    await this.persistComputers(computers);
    if (this.state.machine?.computer?.id === computerId) this.connect(computers);
    else this.setState({ ...this.state, computers });
  }

  /** A pretend Mac, for trying the app without pairing (and for App Review). */
  enterDemo(): void {
    if (this.state.machine?.mode === 'demo') return;
    const channel = new DemoChannel();
    this.activate(this.state.computers, { mode: 'demo', computer: null, channel, ...this.stores(channel) });
  }

  /** Leaves the demo for the selected computer if one is paired, otherwise for the pairing screen. */
  exitDemo(): void {
    if (this.state.machine?.mode !== 'demo') return;
    this.connect(this.state.computers);
  }

  /**
   * Called when the app returns to the foreground, and on the desktop when
   * the window is shown or focused, the network returns or the Mac woke: each
   * connection skips its backoff, restarts a hanging attempt or checks that
   * an open socket still answers. A mere focus does not refresh the account.
   */
  wake(reason?: WakeReason): void {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.asleep) {
      this.asleep = false;
      this.syncWatches();
      this.notify();
    }
    const channel = this.state.machine?.channel;
    if (isComputerChannel(channel)) channel.wake();
    for (const watch of this.watches.values()) watch.channel.wake();
    for (const own of this.syncChannels.values()) own.wake();
    folderSync.wake();
    this.state.machine?.activity?.setBackground(false);
    this.state.machine?.workspaces.setBackground(false);
    if (this.state.account && reason !== 'focus') void this.refreshAccount().catch(() => {});
  }

  /** 「重新连接」: the current computer's connection starts over now, whatever its state. */
  reconnect(): void {
    const channel = this.state.machine?.channel;
    if (isComputerChannel(channel)) {
      if (typeof channel.reconnect === 'function') channel.reconnect();
      else channel.wake();
    }
    for (const watch of this.watches.values()) watch.channel.wake();
  }

  /**
   * The desktop window was hidden (⌘W) or shown. It keeps watching every
   * terminal while hidden, since that is how it notifies, only less often.
   */
  setWindowHidden(hidden: boolean): void {
    this.windowHidden = hidden;
    this.state.machine?.activity?.setHidden(hidden);
  }

  /**
   * The other paired computers, each with one connection that carries
   * nothing but its inbox and the status of its recent terminals, so their
   * completions and questions show up too. The desktop keeps them always; the
   * phone while it is in the foreground. The same array until they change,
   * which notifies `subscribe` listeners.
   */
  watchedInboxes(): readonly InboxWatch[] {
    return this.watchList;
  }

  /**
   * The phone app went to the background. Only running terminals are still
   * watched (a finished turn can raise a local alert while the OS lets the app
   * run); idle ones and other windows wait until `wake`. A desktop window that
   * is merely hidden keeps watching everything, since that is how it notifies.
   */
  sleep(): void {
    if (desktopBridge()) return;
    this.state.machine?.activity?.setBackground(true);
    this.state.machine?.workspaces.setBackground(true);
    // The OS would drop them anyway; the computers' push notifications take
    // over. Not at once: Android reports a permission prompt or a picker as
    // the background too, and reconnecting every computer after each costs.
    if (!this.asleep && !this.sleepTimer) {
      this.sleepTimer = setTimeout(() => {
        this.sleepTimer = null;
        this.asleep = true;
        this.syncWatches();
        this.notify();
      }, WATCH_SLEEP_GRACE_MS);
    }
  }

  async login(server: string, username: string, password: string, create: boolean): Promise<void> {
    if (this.state.account) throw new Error('请先退出当前账号。');
    const account = await signIn(server, username, password, create);
    try { await saveAccount(account); }
    catch (error) { await accountRequest(account.serverUrl, 'logout', 'POST', undefined, account.token).catch(() => {}); throw error; }
    this.accountGeneration++;
    this.setState({ ...this.state, account, accountError: null, signedOut: null });
    await this.refreshAccount();
  }

  /** Hides the notice about an automatic sign-out. */
  dismissSignedOut(): void {
    if (this.state.signedOut) this.setState({ ...this.state, signedOut: null });
  }

  refreshAccount(): Promise<void> {
    if (this.accountRefresh) return this.accountRefresh;
    const account = this.state.account;
    if (!account) return Promise.resolve();
    const generation = this.accountGeneration;
    const refresh = this.syncAccount(account, generation).finally(() => { if (this.accountRefresh === refresh) this.accountRefresh = null; });
    this.accountRefresh = refresh;
    return refresh;
  }

  private async syncAccount(account: AccountSession, generation: number): Promise<void> {
    try {
      const result = await accountRequest<{ computers: AccountComputer[] }>(account.serverUrl, 'computers', 'GET', undefined, account.token);
      if (generation !== this.accountGeneration) return;
      if (!Array.isArray(result.computers)) throw new Error('服务器返回的电脑列表无效。');
      const previous = this.state.computers;
      const local = previous.computers.filter((c) => !c.accountId && !(c.broker.serverUrl === account.serverUrl && result.computers.some((remote) => remote.relay_id === c.broker.relayId)));
      const computers: StoredComputer[] = result.computers.map((c) => {
        if (typeof c.relay_id !== 'string' || typeof c.device_id !== 'string' || typeof c.name !== 'string') throw new Error('服务器返回的电脑信息无效。');
        const existing = previous.computers.find((p) => (!p.accountId || p.accountId === account.user.id) && p.broker.serverUrl === account.serverUrl && p.broker.relayId === c.relay_id);
        return { id: existing?.id ?? `account:${account.user.id}:${c.relay_id}`, accountId: account.user.id, name: c.name, online: c.online,
          broker: { serverUrl: account.serverUrl, relayId: c.relay_id, deviceId: c.device_id, token: account.token }, pairedAt: c.paired_at };
      });
      const list: ComputerList = { ...previous, computers: [...local, ...computers] };
      if (!list.computers.some((c) => c.id === list.selectedId)) list.selectedId = list.computers[0]?.id ?? null;
      await this.persistComputers(list);
      if (generation !== this.accountGeneration) return;
      const current = this.state.machine?.computer;
      const updated = list.computers.find((c) => c.id === current?.id);
      if (this.state.machine?.mode !== 'demo' && (!current || !updated || current.broker.token !== updated.broker.token)) this.connect(list);
      else this.setState({ ...this.state, computers: list, machine: this.state.machine && updated ? { ...this.state.machine, computer: updated } : this.state.machine });
      this.setState({ ...this.state, accountError: null });
    } catch (error) {
      if (generation !== this.accountGeneration) return;
      if (error instanceof AccountError && error.status === 401) {
        await this.clearAccount();
        this.setState({ ...this.state, signedOut: `账号「${account.user.username}」的登录已过期，已自动退出。它的电脑已从${desktopBridge() ? '这个 App' : '这台手机'}移除，重新登录后会回来。` });
        throw error;
      }
      this.setState({ ...this.state, accountError: error instanceof Error ? error.message : '同步失败，请重试。' });
      throw error;
    }
  }

  async bindExisting(computerId: string): Promise<void> {
    const account = this.requireAccount();
    const computer = this.state.computers.computers.find((c) => c.id === computerId);
    if (!computer || computer.accountId || accountServer(computer.broker.serverUrl) !== account.serverUrl) throw new Error('只能绑定当前服务器上已配对的电脑。');
    await accountRequest(account.serverUrl, 'computers', 'POST', { relay_id: computer.broker.relayId, device_token: computer.broker.token, name: computer.name }, account.token);
    this.invalidateAccountRefresh();
    await this.refreshAccount();
  }

  async logout(): Promise<void> {
    const account = this.requireAccount();
    this.invalidateAccountRefresh();
    try { await accountRequest(account.serverUrl, 'logout', 'POST', undefined, account.token); }
    catch (error) { if (!(error instanceof AccountError && error.status === 401)) throw error; }
    await this.clearAccount();
  }

  async changePassword(oldPassword: string, password: string): Promise<void> {
    const account = this.requireAccount();
    await accountRequest(account.serverUrl, 'password', 'POST', { old_password: oldPassword, password }, account.token);
  }

  async deleteAccount(password: string): Promise<void> {
    const account = this.requireAccount();
    // A refresh landing after the delete would get 401 and report an expired login.
    this.invalidateAccountRefresh();
    await accountRequest(account.serverUrl, 'me', 'DELETE', { password }, account.token);
    await this.clearAccount();
  }

  private requireAccount(): AccountSession {
    if (!this.state.account) throw new Error('请先登录账号。');
    return this.state.account;
  }

  private async clearAccount(): Promise<void> {
    this.invalidateAccountRefresh();
    await saveAccount(null);
    const removed = this.state.computers.computers.filter((c) => c.accountId);
    const remaining = this.state.computers.computers.filter((c) => !c.accountId);
    const computers = { ...this.state.computers, computers: remaining, selectedId: remaining.some((c) => c.id === this.state.computers.selectedId) ? this.state.computers.selectedId : remaining[0]?.id ?? null };
    await this.persistComputers(computers);
    this.setState({ ...this.state, account: null, accountError: null });
    this.connect(computers);
    for (const computer of removed) {
      void forgetInbox(inboxStorageKey(computer.id));
      void forgetInputs(computer.id).catch(() => {});
      void forgetConversations(computer.id).catch(() => {});
      void forgetTerminalCaches(computer.id); void forgetWorkspaceCache(computer.id);
      sessionMemory.forgetComputer(computer.id);
      void keyboardProfiles().forgetComputer(computer.id);
    }
  }

  private invalidateAccountRefresh(): void {
    this.accountGeneration++;
    this.accountRefresh = null;
  }

  private persistComputers(computers: ComputerList): Promise<void> {
    const write = this.computerWrites.then(() => saveComputers(computers));
    this.computerWrites = write.catch(() => {});
    return write;
  }

  private connect(computers: ComputerList, target?: SurfaceTarget): void {
    const computer = selectedComputer(computers);
    if (!computer) {
      this.activate(computers, null);
      return;
    }
    // One live inbox per computer: the selected one takes over from its watch, on the desktop with its connection.
    const preference = computers.transport?.[computer.id] ?? 'auto';
    const taken = this.takeWatchChannel(computer, preference);
    if (!taken) this.releaseWatch(computer.id);
    const channel = taken ?? createComputerChannel(computer, preference, log);
    this.activate(computers, channel ? { mode: 'relay', computer, channel, ...this.stores(channel, computer, target) } : null);
    if (taken) {
      // Already open: the new stores hear it now, as if it had just connected (and a stale
      // socket is probed). Waiting out a backoff, or refused: try at once, as a new connection would.
      if (taken.isOpen) taken.replayStatus?.();
      if (taken.status.state === 'auth_failed') taken.reconnect();
      else taken.wake();
    }
  }

  /** The demo's inbox is not saved; a computer's inbox is, per computer. */
  private stores(channel: RpcChannel, computer: StoredComputer | null = null, target?: SurfaceTarget) {
    const memory = computer ? sessionMemory.computer(computer.id) : null;
    // Phones keep a smaller cache: it is for showing the last screen at once
    // after the OS dropped the connection, not for a long history.
    const desktop = desktopBridge() !== null;
    const cached = computer ? terminalCaches(computer.id, desktop ? undefined : PHONE_CACHE_LIMITS) : undefined;
    const terminalRepository = cached ? new TerminalRepository(channel, cached.heads) : undefined;
    const workspaces = new WorkspaceStore(channel, memory?.windowId ?? null, terminalRepository && computer ? {
      computerId: computer.id, background: (method, params) => terminalRepository.background(method, params),
    } : {});
    const session = new TerminalSession(channel, { liveLines: getPrefs().historyLines, log,
      screenCache: cached?.screens,
      canSubscribe: (t) => {
        const s = workspaces.getState();
        const found = (s.surfaces[t.workspaceId] ?? s.known.surfaces[t.workspaceId] ?? []).find((item) => item.id === t.surfaceId);
        return !found || isTerminalSurface(found);
      },
      ...(computer ? { readingForTarget: (target) => sessionMemory.computer(computer.id).reading[surfaceMemoryKey(target)] ?? null,
        saveReading: (target, position) => sessionMemory.rememberReading(computer.id, target, position) } : {}),
    });
    const first = target ?? memory?.lastTarget;
    if (first) session.setTarget(first);
    const inbox = new InboxStore(channel, computer ? { storageKey: inboxStorageKey(computer.id) } : {});
    // A finished turn moves its whole workspace to the top of the sidebar (workspaceOrder.ts).
    if (computer) raiseOnResult(inbox, (workspaceId) => sessionMemory.raise(computer.id, workspaceId, workspaces.getState().workspaces));
    const activity = computer ? new TerminalActivityStore(channel, {
      repository: terminalRepository,
      // Passes over the terminals that are not on screen (the one shown reads
      // itself), with at most one batched read each, so this bounds the request
      // rate: a running terminal is read every few seconds, an idle one every
      // quarter minute, and less often while the desktop window is hidden.
      pollMs: 2000,
      targets: () => {
        return [...sessionMemory.computer(computer.id).recent, ...workspaces.activityTargets()];
      },
      onActivity: (target, at) => sessionMemory.activity(computer.id, target, at),
      onComplete: completionAlert(inbox, (workspaceId) => sessionMemory.raise(computer.id, workspaceId, workspaces.getState().workspaces)),
      onProgress: (target, at) => inbox.resolveAnswered(target.workspaceId, target.surfaceId, at),
    }) : undefined;
    if (this.windowHidden) activity?.setHidden(true);
    return {
      session, workspaces, inbox, activity, terminalRepository,
    };
  }

  private releaseWatch(computerId: string): void {
    const watch = this.watches.get(computerId);
    if (!watch) return;
    this.watches.delete(computerId);
    this.watchList = [...this.watches.values()];
    watch.activity.dispose();
    watch.inbox.dispose();
    watch.workspaces?.dispose();
    watch.repository?.dispose();
    watch.channel.stop();
  }

  /**
   * Desktop: the watch's connection, taken over by the computer being
   * selected, so switching does not connect again. Its own stores go; the
   * channel keeps running (null when there is no such watch).
   */
  private takeWatchChannel(computer: StoredComputer, preference: TransportPreference): ComputerChannel | null {
    const watch = this.watches.get(computer.id);
    if (!watch || desktopBridge() === null || !sameCredentials(computer, watch.computer) || watch.preference !== preference) return null;
    this.watches.delete(computer.id);
    this.watchList = [...this.watches.values()];
    watch.activity.dispose();
    watch.inbox.dispose();
    watch.workspaces?.dispose();
    watch.repository?.dispose();
    return watch.channel;
  }

  /**
   * Keeps one inbox-only connection to every paired computer but the
   * selected one (the desktop always, the phone in the foreground). The
   * phone shows their state on its computer bar and their alerts as banners;
   * switching to one is then a tap. The gateway pushes notification events to every
   * connected device and `inbox.sync` replays what was missed; no terminal is
   * subscribed. The terminals visited recently there are read now and then,
   * at the pace of a hidden window, so a turn that finishes without a hook
   * still raises 「对话已完成」. Shared windows are left out: their key only
   * reaches one terminal.
   */
  private syncWatches(): void {
    const desktop = desktopBridge() !== null;
    const selected = this.state.machine?.computer?.id ?? null;
    // A sync connection of its own is dropped once another one reaches that computer, or it is gone.
    for (const [id, channel] of [...this.syncChannels]) {
      const computer = this.state.computers.computers.find((c) => c.id === id);
      if (!computer || id === selected || (desktop && !computer.share) || !folderSync.uses(id)) { channel.stop(); this.syncChannels.delete(id); }
    }
    const transport = this.state.computers.transport ?? {};
    const wanted = new Map((desktop || !this.asleep) && this.state.phase !== 'loading'
      ? this.state.computers.computers.filter((c) => c.id !== selected && !c.share).map((c) => [c.id, c] as const) : []);
    for (const [id, watch] of [...this.watches]) {
      const computer = wanted.get(id);
      if (!computer || !sameCredentials(computer, watch.computer) || (transport[id] ?? 'auto') !== watch.preference) this.releaseWatch(id);
      // Renamed: same connection, new name.
      else if (computer !== watch.computer) this.watches.set(id, { ...watch, computer });
    }
    for (const [id, computer] of wanted) {
      if (this.watches.has(id)) continue;
      const preference = transport[id] ?? 'auto';
      const spare = this.spare?.computer.id === id && this.spare.preference === preference && sameCredentials(computer, this.spare.computer) ? this.spare.channel : null;
      if (spare) this.spare = null;
      const channel = spare ?? createComputerChannel(computer, preference, (message) => log(`[inbox ${computer.name}] ${message}`));
      if (!channel) continue;
      const inbox = new InboxStore(channel, { storageKey: inboxStorageKey(id) });
      // Desktop: the sidebar lists this computer's workspaces too (from its cache first), and
      // every terminal's status comes from one batched summary read per pass.
      const repository = desktop ? new TerminalRepository(channel, terminalCaches(id).heads) : undefined;
      const workspaces = repository ? new WorkspaceStore(channel, sessionMemory.computer(id).windowId ?? null, {
        computerId: id, background: (method, params) => repository.background(method, params),
      }) : undefined;
      raiseOnResult(inbox, (workspaceId) => sessionMemory.raise(id, workspaceId, workspaces?.getState().workspaces));
      const activity = new TerminalActivityStore(channel, {
        ...(repository ? { repository } : {}),
        targets: () => [...sessionMemory.computer(id).recent, ...(workspaces?.activityTargets() ?? [])],
        onActivity: (target, at) => sessionMemory.activity(id, target, at),
        onComplete: completionAlert(inbox, (workspaceId) => sessionMemory.raise(id, workspaceId)),
        onProgress: (target, at) => inbox.resolveAnswered(target.workspaceId, target.surfaceId, at),
        pollMs: 5000, hiddenPollMs: 10_000,
      });
      // Nobody is looking at this computer: pace it like a hidden window.
      activity.setHidden(true);
      this.watches.set(id, { computer, preference, channel, inbox, activity, ...(workspaces ? { workspaces } : {}), ...(repository ? { repository } : {}) });
      channel.start();
      // Kept from the computer just left: already open, so its new stores hear that now.
      if (spare?.isOpen) spare.replayStatus?.();
    }
    // Not wanted as a watch (forgotten, or its way to connect changed): closed.
    if (this.spare) { this.spare.channel.stop(); this.spare = null; }
    if (this.watchList.length !== this.watches.size || this.watchList.some((watch) => this.watches.get(watch.computer.id) !== watch)) this.watchList = [...this.watches.values()];
    // While any computer is paired, the Mac must not nap the app: hidden, it
    // still keeps the connections and raises the notifications.
    const awake = desktop && this.state.computers.computers.length > 0;
    if (desktop && awake !== this.keptAwake) {
      this.keptAwake = awake;
      void desktopBridge()?.keepAwake?.(awake)?.catch(() => {});
    }
  }

  private activate(computers: ComputerList, machine: Machine | null): void {
    for (const dispose of this.machineObservers) dispose();
    this.machineObservers = [];
    const previous = this.state.machine;
    if (previous) {
      previous.activity?.dispose();
      previous.terminalRepository?.dispose();
      previous.session.setTarget(null);
      previous.session.dispose();
      previous.workspaces.dispose();
      previous.inbox.dispose();
      // Desktop: its connection stays, for the watch it becomes (no surface is subscribed now).
      if (isComputerChannel(previous.channel)) {
        if (desktopBridge() !== null && previous.computer && !previous.computer.share) {
          this.spare?.channel.stop();
          this.spare = { computer: previous.computer, preference: this.state.computers.transport?.[previous.computer.id] ?? 'auto', channel: previous.channel };
        } else previous.channel.stop();
      }
    }
    this.setState({ ...this.state, phase: machine ? 'ready' : 'unpaired', computers, machine });
    this.restoreNavigation = machine?.computer && (machine.session.getState().target || sessionMemory.computer(machine.computer.id).source) ? machine.computer.id : null;
    if (machine?.computer) this.observeMachine(machine);
    if (machine && isComputerChannel(machine.channel)) machine.channel.start();
    else if (machine) void machine.workspaces.refresh();
  }

  /** Consumed once by the tab layout; explicit notification/deep-link navigation wins. */
  takeRestoredRoute(computerId: string | null): '/terminal' | '/sources' | null {
    if (!computerId || this.restoreNavigation !== computerId) return null;
    this.restoreNavigation = null;
    const memory = sessionMemory.computer(computerId);
    return memory.lastView === 'source' && memory.source ? '/sources' : memory.lastTarget ? '/terminal' : null;
  }

  private observeMachine(machine: Machine): void {
    const computerId = machine.computer!.id;
    let lastTarget = machine.session.getState().target;
    let lastInputRevision = machine.session.getState().inputRevision ?? 0;
    let validated = false;
    const capture = () => {
      const target = machine.session.getState().target, state = machine.workspaces.getState();
      if (!target) { lastTarget = null; return; }
      const changed = !lastTarget || surfaceMemoryKey(lastTarget) !== surfaceMemoryKey(target);
      const inputRevision = machine.session.getState().inputRevision ?? 0;
      if (changed || inputRevision !== lastInputRevision) machine.activity?.prioritize(target);
      lastInputRevision = inputRevision;
      lastTarget = target;
      const workspace = state.workspaces.find((w) => w.id === target.workspaceId) ?? state.known.workspaces[target.workspaceId];
      const surface = (state.surfaces[target.workspaceId] ?? state.known.surfaces[target.workspaceId] ?? []).find((s) => s.id === target.surfaceId);
      if (surface && !isTerminalSurface(surface)) {
        machine.session.cancelNonTerminalSubscription();
        return;
      }
      const previous = sessionMemory.computer(computerId).recent.find((r) => surfaceMemoryKey(r) === surfaceMemoryKey(target));
      sessionMemory.visit(computerId, { ...target, title: surface?.title ?? previous?.title ?? '终端', workspaceTitle: workspace?.title ?? previous?.workspaceTitle ?? '工作区', windowId: state.workspaces.some((w) => w.id === target.workspaceId) ? state.selectedWindowId : previous?.windowId ?? null }, changed);
    };
    this.machineObservers.push(machine.session.subscribe(capture), machine.workspaces.subscribe(() => {
      const state = machine.workspaces.getState();
      if (state.loaded && !state.error && state.selectedWindowId) sessionMemory.rememberWindow(computerId, state.selectedWindowId);
      capture();
      void machine.activity?.refresh();
    }), machine.channel.onStatus((status) => {
      if (status.state !== 'open' || validated) return;
      validated = true;
      const target = machine.session.getState().target;
      if (!target) return;
      void listSurfaces(machine.channel, target.workspaceId).then((surfaces) => {
        if (surfaces.some((s) => s.id === target.surfaceId)) return;
        if (this.state.machine === machine && machine.session.getState().target === target) {
          sessionMemory.forgetTarget(computerId, target); machine.session.setTarget(null);
        }
      }).catch((error: unknown) => {
        if (error instanceof RpcCallError && ['not_found', 'workspace_not_found', 'surface_not_found'].includes(error.code) && this.state.machine === machine && machine.session.getState().target === target) {
          sessionMemory.forgetTarget(computerId, target); machine.session.setTarget(null);
        }
      });
    }));
  }

  private setState(state: AppStoreState): void {
    const previous = this.state;
    this.state = state;
    if (state.computers !== previous.computers || state.machine !== previous.machine || state.phase !== previous.phase) { this.syncWatches(); folderSync.refresh(); }
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/**
 * A finished turn found by reading the terminal becomes an inbox item (once,
 * unless a hook already reported it), and its workspace goes to the top.
 */
function completionAlert(inbox: InboxStore, raise: (workspaceId: string) => void) {
  return (target: ActivityTarget, id: string, body: string) => {
    raise(target.workspaceId);
    // Some hosts already send completion hooks. Keep one alert for the turn.
    if (inbox.getState().items.some(item => !item.id.startsWith('terminal-complete:') && !item.needsInput && item.workspaceId === target.workspaceId &&
      (!item.surfaceId || item.surfaceId === target.surfaceId) && Date.now() - item.at < 10_000)) return;
    inbox.ingest({ type: 'event', category: 'notification', name: 'notification.created', payload: {
      id, task_id: id, workspace_id: target.workspaceId, surface_id: target.surfaceId, state: 'completed',
      title: '对话已完成', subtitle: `${target.workspaceTitle} · ${target.title}`, body, ts: Date.now() / 1000,
    } });
  };
}

/** A completion the computer reports (a hook, the gateway's own detection) moves its workspace up too; questions do not. */
function raiseOnResult(inbox: InboxStore, raise: (workspaceId: string) => void) {
  inbox.onNew((item) => { if (!item.needsInput && item.workspaceId) raise(item.workspaceId); });
}

function sameCredentials(a: StoredComputer, b: StoredComputer): boolean {
  return a.broker.serverUrl === b.broker.serverUrl && a.broker.relayId === b.broker.relayId && a.broker.token === b.broker.token
    && a.broker.deviceId === b.broker.deviceId && a.lan?.url === b.lan?.url && a.lan?.token === b.lan?.token;
}

export const appStore = new AppStore();

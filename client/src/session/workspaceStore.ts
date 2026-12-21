import type { ConnectionStatus } from '../protocol/connection';
import { SnapshotCache } from './snapshotCache';
import { cacheStorage } from './cacheStorage';
import { describeError, type RpcChannel } from './terminalSession';
import {
  isTerminalSurface,
  listSurfaces,
  listWindows,
  listWorkspacesIn,
  type SurfaceInfo,
  type WindowInfo,
  type WorkspaceInfo,
  type WorkspaceListing,
} from './surfaces';

export type WorkspaceState = {
  workspaces: readonly WorkspaceInfo[];
  /** Terminals per workspace id. */
  surfaces: Readonly<Record<string, readonly SurfaceInfo[]>>;
  /**
   * cmux's windows. Empty when cmux has no `window.list` (older builds); the
   * list then covers the key window, as it did before windows were supported.
   */
  windows: readonly WindowInfo[];
  /** The window `workspaces` belong to; null means cmux's key window, unscoped. */
  selectedWindowId: string | null;
  /**
   * Every workspace and terminal seen on this connection, in any window, so
   * an open terminal keeps its titles after the list switches windows.
   */
  known: { workspaces: Readonly<Record<string, WorkspaceInfo>>; surfaces: Readonly<Record<string, readonly SurfaceInfo[]>> };
  /**
   * Workspaces whose terminals the last refresh could not read and that had
   * no earlier list to keep showing: their count is unknown, not zero.
   */
  unreadSurfaces?: Readonly<Record<string, true>>;
  loading: boolean;
  /** Set once a refresh has finished, successfully or not; cleared while switching windows. */
  loaded: boolean;
  error: string | null;
};

/** Workspace and surface changes from cmux; `agent` and `hook` events fire far too often to refetch on. */
const REFRESH_CATEGORIES = new Set(['workspace', 'surface', 'source']);
const EVENT_DEBOUNCE_MS = 1_500;
/**
 * `surface.list` calls in flight at once. A gateway that answers one request
 * at a time (older relays) would otherwise hold the later ones in its queue
 * until the phone's timeout runs out on them.
 */
export const SURFACE_LIST_CONCURRENCY = 3;
/** Waits before reading again the terminals a refresh failed to read. */
export const SURFACE_RETRY_MS = [2_000, 5_000, 15_000, 30_000];

/** `run` over `items`, at most `limit` at a time, results in item order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
type WindowSnapshot = { workspaces: readonly WorkspaceInfo[]; surfaces: WorkspaceState['surfaces']; at: number };
type SavedWorkspaces = { state: WorkspaceState; snapshots: [string, WindowSnapshot][] };
const caches = new Map<string, SnapshotCache<SavedWorkspaces>>();
function workspaceCache(computerId: string) {
  let cache = caches.get(computerId);
  if (!cache) {
    cache = new SnapshotCache<SavedWorkspaces>(cacheStorage(`workspaces:${computerId}`), value => {
      const raw = value as SavedWorkspaces | null;
      if (!raw?.state || !Array.isArray(raw.state.windows) || !Array.isArray(raw.state.workspaces) || !raw.state.surfaces || !raw.state.known?.workspaces || !raw.state.known?.surfaces || !Array.isArray(raw.snapshots)) return null;
      if (!raw.state.windows.every(window => typeof window.id === 'string') || !raw.snapshots.every(item => Array.isArray(item) && typeof item[0] === 'string' && Array.isArray(item[1]?.workspaces) && item[1]?.surfaces)) return null;
      return raw;
    });
    caches.set(computerId, cache);
  }
  return cache;
}
export async function forgetWorkspaceCache(computerId: string) { const cache = workspaceCache(computerId); caches.delete(computerId); await cache.clear(); }

/**
 * Which window to list: the one asked for while it still exists, else cmux's
 * key window (what the user sees on the Mac), else the window cmux listed by
 * default, else the first. Null when cmux reported no windows.
 */
export function chooseWindow(windows: readonly WindowInfo[], requested: string | null, reported: string | null): string | null {
  if (windows.length === 0) return null;
  if (requested && windows.some((w) => w.id === requested)) return requested;
  return (windows.find((w) => w.key) ?? windows.find((w) => w.id === reported) ?? windows[0]).id;
}

/**
 * The Mac's workspaces and their terminals, for the list screen and the
 * terminal header. Lists one cmux window at a time (cmux scopes
 * `workspace.list` to a window), the key window unless another is selected.
 * Refreshes when the connection opens, when cmux reports a workspace or
 * surface change, and on request (pull to refresh, screen focus).
 */
export class WorkspaceStore {
  private state: WorkspaceState = {
    workspaces: [],
    surfaces: {},
    windows: [],
    selectedWindowId: null,
    known: { workspaces: {}, surfaces: {} },
    loading: false,
    loaded: false,
    error: null,
  };
  private listeners = new Set<() => void>();
  private disposers: (() => void)[] = [];
  private inFlight: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  /** Bumped when the listed window changes; a load started before that is dropped. */
  private generation = 0;
  private snapshots = new Map<string, WindowSnapshot>();
  private discovering = false;
  private discoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private inBackground = false;
  private liveLoaded = false;
  private cache: SnapshotCache<SavedWorkspaces> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;

  constructor(private readonly channel: RpcChannel, initialWindowId: string | null = null,
    private options: { computerId?: string; background?: RpcChannel['call'] } = {}) {
    this.state = { ...this.state, selectedWindowId: initialWindowId };
    if (options.computerId) {
      this.cache = workspaceCache(options.computerId);
      void this.cache.get('state').then(saved => {
        if (!saved || this.disposed || this.liveLoaded) return;
        this.snapshots = new Map(saved.snapshots);
        const selectedWindowId = initialWindowId ?? saved.state.selectedWindowId;
        const snapshot = selectedWindowId ? this.snapshots.get(selectedWindowId) : null;
        this.update({ ...saved.state, ...(snapshot ? { workspaces: snapshot.workspaces, surfaces: snapshot.surfaces } : {}), selectedWindowId, loading: false, loaded: true, error: null });
      });
    }
    this.disposers.push(
      channel.onStatus((status: ConnectionStatus) => {
        if (status.state === 'open') void this.refresh();
      }),
      channel.onPush((frame) => {
        if (frame.type === 'event' && REFRESH_CATEGORIES.has(frame.category)) this.refreshSoon();
        if (frame.type === 'event' && frame.category === 'system' && frame.name === 'cmux.reset') this.refreshSoon();
      }),
    );
  }

  getState = (): WorkspaceState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispose(): void {
    this.disposed = true;
    if (this.discoveryTimer) clearTimeout(this.discoveryTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    void this.cache?.flush();
    for (const dispose of this.disposers) dispose();
    this.disposers = [];
    if (this.debounce) clearTimeout(this.debounce);
    this.generation++;
    this.listeners.clear();
  }

  /**
   * One refresh at a time. Requests made during a refresh share one more run
   * afterwards, and their promise settles when that run has finished.
   */
  refresh(): Promise<void> {
    if (this.inFlight) {
      const rerun = () => {
        this.queued = null;
        return this.refresh();
      };
      this.queued ??= this.inFlight.then(rerun, rerun);
      return this.queued;
    }
    const load = this.load().finally(() => {
      this.inFlight = null;
    });
    this.inFlight = load;
    return load;
  }

  /**
   * Lists another cmux window's workspaces. Workspace ids belong to their
   * window, so the old list goes at once instead of showing under the new
   * window's chip.
   */
  selectWindow(windowId: string): Promise<void> {
    if (windowId === this.state.selectedWindowId) return Promise.resolve();
    if (!this.state.windows.some((w) => w.id === windowId)) return Promise.resolve();
    this.generation++;
    const cached = this.snapshots.get(windowId);
    this.update({ selectedWindowId: windowId, workspaces: cached?.workspaces ?? [], surfaces: cached?.surfaces ?? {}, loaded: Boolean(cached), error: null });
    return this.refresh();
  }

  private refreshSoon(): void {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.refresh();
    }, EVENT_DEBOUNCE_MS);
  }

  private async load(): Promise<void> {
    if (!this.channel.isOpen) {
      if (this.state.loading) this.update({ loading: false });
      return;
    }
    const generation = this.generation;
    const requested = this.state.selectedWindowId;
    this.update({ loading: true });
    // The window list and the current window's workspaces in one round trip.
    const [windowsResult, listingResult] = await Promise.allSettled([
      listWindows(this.channel),
      listWorkspacesIn(this.channel, requested),
    ]);
    if (generation !== this.generation) return;
    // A failed `window.list` is not fatal: older cmux has none, and the list
    // then covers the key window as before. Keep what an earlier refresh found.
    const windows = windowsResult.status === 'fulfilled' ? windowsResult.value : this.state.windows;
    const listed = listingResult.status === 'fulfilled' ? listingResult.value : null;
    const selectedWindowId = chooseWindow(windows, requested, listed?.windowId ?? null);
    try {
      let listing: WorkspaceListing | null =
        listed && (selectedWindowId === requested || listed.windowId === selectedWindowId) ? listed : null;
      if (!listing) {
        if (selectedWindowId === requested && listingResult.status === 'rejected') throw listingResult.reason;
        // The window to list changed (first load, or the listed window was closed).
        listing = await listWorkspacesIn(this.channel, selectedWindowId);
        if (generation !== this.generation) return;
      }
      const { workspaces } = listing;
      const listedWindow = listing.windowId ?? selectedWindowId;
      const lists = await mapLimit(workspaces, SURFACE_LIST_CONCURRENCY,
        (workspace) => listSurfaces(this.channel, workspace.id, listedWindow).catch(() => null));
      if (generation !== this.generation) return;
      // A terminal list that could not be read is unknown, not empty: keep the
      // last one seen instead of showing 0 terminals, and read it again soon.
      const surfaces: Record<string, readonly SurfaceInfo[]> = {};
      const read: Record<string, readonly SurfaceInfo[]> = {};
      const unreadSurfaces: Record<string, true> = {};
      let failed = 0;
      workspaces.forEach((workspace, i) => {
        const list = lists[i];
        if (list) { surfaces[workspace.id] = read[workspace.id] = list; return; }
        failed++;
        const previous = this.state.surfaces[workspace.id] ?? this.state.known.surfaces[workspace.id];
        if (previous) surfaces[workspace.id] = previous;
        else unreadSurfaces[workspace.id] = true;
      });
      const known = {
        workspaces: { ...this.state.known.workspaces, ...Object.fromEntries(workspaces.map((w) => [w.id, w])) },
        surfaces: { ...this.state.known.surfaces, ...read },
      };
      this.liveLoaded = true;
      if (selectedWindowId) this.snapshots.set(selectedWindowId, { workspaces, surfaces, at: Date.now() });
      for (const id of this.snapshots.keys()) if (windows.length && !windows.some(window => window.id === id)) this.snapshots.delete(id);
      this.update({ windows, selectedWindowId, workspaces, surfaces, known, unreadSurfaces, loading: false, loaded: true, error: null });
      this.persist();
      this.scheduleRetry(failed > 0);
      void this.discoverWindows();
    } catch (error) {
      if (generation !== this.generation) return;
      // A working window.list must stay usable even when one source times out.
      // Never put the previous window's terminals under a different selection.
      const cached = selectedWindowId ? this.snapshots.get(selectedWindowId) : undefined;
      this.update({
        windows, selectedWindowId, loading: false, loaded: true, error: describeError(error),
        ...(selectedWindowId !== requested
          ? { workspaces: cached?.workspaces ?? [], surfaces: cached?.surfaces ?? {}, unreadSurfaces: {} }
          : {}),
      });
      this.scheduleRetry(Boolean(selectedWindowId));
    }
  }

  private scheduleRetry(needed: boolean) {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (!needed) { this.retries = 0; return; }
    if (this.disposed) return;
    const delay = SURFACE_RETRY_MS[Math.min(this.retries, SURFACE_RETRY_MS.length - 1)];
    this.retries++;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.refresh(); }, delay);
  }

  /** Include other cmux windows without selecting them or discarding the visible list. */
  activityTargets() {
    const targets = [...this.snapshots].flatMap(([windowId, snapshot]) => snapshot.workspaces.flatMap(workspace =>
      (snapshot.surfaces[workspace.id] ?? []).filter(isTerminalSurface).map(surface => ({ workspaceId: workspace.id, surfaceId: surface.id, title: surface.title, workspaceTitle: workspace.title, windowId }))));
    const current = this.state.workspaces.flatMap(workspace => (this.state.surfaces[workspace.id] ?? []).filter(isTerminalSurface).map(surface => ({
      workspaceId: workspace.id, surfaceId: surface.id, title: surface.title, workspaceTitle: workspace.title, windowId: this.state.selectedWindowId,
    })));
    return [...targets, ...current];
  }
  /** Other windows are listed only while the app is in front; the visible list still follows cmux events. */
  setBackground(background: boolean) {
    if (this.inBackground === background) return;
    this.inBackground = background;
    if (!background) void this.discoverWindows();
  }
  private persist() { this.cache?.set('state', { state: this.state, snapshots: [...this.snapshots] }); }
  private async discoverWindows() {
    if (!this.options.background || this.inBackground || this.discovering || this.disposed || !this.channel.isOpen) return;
    this.discovering = true;
    if (this.discoveryTimer) clearTimeout(this.discoveryTimer);
    const channel: RpcChannel = { ...this.channel, isOpen: this.channel.isOpen, call: this.options.background, onPush: () => () => {}, onStatus: () => () => {} };
    try {
      for (const window of this.state.windows) {
        if (this.disposed || !this.channel.isOpen) break;
        if (window.id === this.state.selectedWindowId || Date.now() - (this.snapshots.get(window.id)?.at ?? 0) < 30_000) continue;
        const listing = await listWorkspacesIn(channel, window.id);
        const surfaces: Record<string, readonly SurfaceInfo[]> = {};
        for (const workspace of listing.workspaces) surfaces[workspace.id] = await listSurfaces(channel, workspace.id, listing.windowId ?? window.id);
        if (this.disposed || !this.channel.isOpen || !this.state.windows.some(item => item.id === window.id)) break;
        // A foreground refresh owns its window if the user selected it meanwhile.
        if (window.id === this.state.selectedWindowId) continue;
        this.snapshots.set(window.id, { workspaces: listing.workspaces, surfaces, at: Date.now() });
        this.update({ known: { workspaces: { ...this.state.known.workspaces, ...Object.fromEntries(listing.workspaces.map(item => [item.id, item])) }, surfaces: { ...this.state.known.surfaces, ...surfaces } } });
        this.persist();
      }
    } catch { /* A background window must not replace the current window's error state. */ }
    finally {
      this.discovering = false;
      if (!this.disposed) this.discoveryTimer = setTimeout(() => { void this.discoverWindows(); }, 30_000);
    }
  }

  private update(patch: Partial<WorkspaceState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

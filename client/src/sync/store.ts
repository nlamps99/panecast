import { desktopBridge } from '../platform/desktop';
import type { RpcChannel } from '../session/terminalSession';
import type { StoredComputer } from '../state/computers';
import { CHUNK_BYTES, initialStatus, SyncEngine, type PairStatus, type SavedBase, type SyncPair } from './engine';
import { DEFAULT_EXCLUDE, DEFAULT_MAX_BYTES, type BaseEntry } from './plan';
import { LocalSide, RemoteSide, SyncError } from './sides';

/**
 * The desktop's folder pairs (Mac): each keeps a folder of this Mac and one
 * of a paired computer, or of a window shared with this Mac, the same. Pairs
 * and what each last synced are kept by the app (folder_sync.rs), apart from
 * the page's storage; the folders themselves are named by id.
 */
type Native = {
  folderSync(op: string, args?: Record<string, unknown>): Promise<unknown>;
  pickSyncFolder(message: string): Promise<unknown>;
  revealSyncFolder(id: string): Promise<void>;
};
export type LocalFolder = { id: string; path: string };
/** `speedLimit`: bytes per second all pairs together may send through the server; 0: no limit. */
export type FolderSyncSnapshot = { ready: boolean; supported: boolean; pairs: SyncPair[]; status: Record<string, PairStatus>; speedLimit: number };
/** A cautious default: a small cloud server's uplink stays free for the terminals. */
export const DEFAULT_SPEED_LIMIT = 512 * 1024;
const MIN_CHUNK_BYTES = 64 * 1024;

/**
 * Spaces out chunks so all pairs together stay under the limit: each chunk
 * is given the next free slot, and waits for it.
 */
export class SpeedLimiter {
  private next = 0;
  constructor(private readonly rate: () => number, private readonly now: () => number = Date.now, private readonly sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))) {}

  async take(bytes: number): Promise<void> {
    const rate = this.rate();
    if (!rate || bytes <= 0) return;
    const now = this.now();
    const start = Math.max(now, this.next);
    this.next = start + bytes / rate * 1000;
    if (start > now) await this.sleep(start - now);
  }

  /** Chunk size under the limit: about a second's worth, between 64 KB and 1 MB. */
  chunkBytes(max: number): number {
    const rate = this.rate();
    return rate ? Math.min(max, Math.max(MIN_CHUNK_BYTES, Math.floor(rate / 3) * 3)) : max;
  }
}
type Deps = { channel(computerId: string): RpcChannel | null; release(computerId: string): void; computer(computerId: string): StoredComputer | undefined };

const native = (): Native | null => {
  const bridge = desktopBridge() as unknown as Partial<Native> | null;
  return bridge?.folderSync && bridge.pickSyncFolder && bridge.revealSyncFolder ? bridge as Native : null;
};

const isString = (v: unknown): v is string => typeof v === 'string';
function parseSpeedLimit(text: unknown): number {
  try {
    const value = isString(text) ? (JSON.parse(text) as { speedLimit?: unknown })?.speedLimit : undefined;
    return typeof value === 'number' && value >= 0 ? value : DEFAULT_SPEED_LIMIT;
  } catch { return DEFAULT_SPEED_LIMIT; }
}

function parsePairs(text: unknown): SyncPair[] {
  if (!isString(text)) return [];
  let value: unknown;
  try { value = JSON.parse(text); } catch { return []; }
  const pairs = (value as { pairs?: unknown })?.pairs;
  if (!Array.isArray(pairs)) return [];
  return pairs.flatMap((item): SyncPair[] => {
    const p = (item ?? {}) as Record<string, unknown>;
    if (![p.id, p.computerId, p.localId, p.localPath].every(isString)) return [];
    return [{ id: p.id as string, computerId: p.computerId as string, computerName: isString(p.computerName) ? p.computerName : '另一台电脑', guest: p.guest === true,
      remoteRoot: isString(p.remoteRoot) ? p.remoteRoot : null, remoteLabel: isString(p.remoteLabel) ? p.remoteLabel : '', localId: p.localId as string,
      localPath: p.localPath as string, exclude: Array.isArray(p.exclude) ? p.exclude.filter(isString) : [...DEFAULT_EXCLUDE],
      maxBytes: typeof p.maxBytes === 'number' && p.maxBytes > 0 ? p.maxBytes : DEFAULT_MAX_BYTES, paused: p.paused === true,
      createdAt: typeof p.createdAt === 'number' ? p.createdAt : 0 }];
  });
}

/** What a pair last synced, as the app keeps it: `{version: 2, roots, entries}`. */
export function parseBase(text: unknown): SavedBase | null {
  if (!isString(text)) return null;
  try {
    const value = JSON.parse(text) as { version?: unknown; roots?: { local?: unknown; remote?: unknown }; entries?: Record<string, unknown> };
    if (value?.version !== 2 || !value.entries || typeof value.entries !== 'object') return null;
    const base = new Map<string, BaseEntry>();
    for (const [path, entry] of Object.entries(value.entries)) {
      const e = entry as Record<string, { size?: unknown; mtimeMs?: unknown }> & { dir?: unknown };
      if (e?.dir === true) base.set(path, (e as { kept?: unknown }).kept === true ? { dir: true, kept: true } : { dir: true });
      else if (typeof e?.local?.size === 'number' && typeof e.local.mtimeMs === 'number' && typeof e.remote?.size === 'number' && typeof e.remote.mtimeMs === 'number') {
        base.set(path, { local: { size: e.local.size, mtimeMs: e.local.mtimeMs }, remote: { size: e.remote.size, mtimeMs: e.remote.mtimeMs } });
      }
    }
    const roots = { ...(isString(value.roots?.local) ? { local: value.roots.local } : {}), ...(isString(value.roots?.remote) ? { remote: value.roots.remote } : {}) };
    return { entries: base, roots };
  } catch { return null; }
}

export const serializeBase = (saved: SavedBase) => JSON.stringify({ version: 2, roots: saved.roots, entries: Object.fromEntries(saved.entries) });

/** One folder inside the other, or the same: syncing both would copy files in circles. */
const overlaps = (a: string, b: string) => {
  const x = a.replace(/\/+$/, ''), y = b.replace(/\/+$/, '');
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
};

/** Holds a pair's place while its previous engine finishes. */
const PENDING = { stop: async () => {}, poke: () => {}, resolveHeld: () => {} } as unknown as SyncEngine;

export class FolderSyncStore {
  private snapshot: FolderSyncSnapshot = { ready: false, supported: false, pairs: [], status: {}, speedLimit: DEFAULT_SPEED_LIMIT };
  private limiter = new SpeedLimiter(() => this.snapshot.speedLimit);
  private listeners = new Set<() => void>();
  private engines = new Map<string, SyncEngine>();
  /** Engines still finishing (their last save): a pair's new engine starts after its old one is done. */
  private stopping = new Map<string, Promise<void>>();
  private deps: Deps | null = null;
  private loading: Promise<void> | null = null;
  private host = '这台 Mac';

  getSnapshot = (): FolderSyncSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<FolderSyncSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  /** Whether a running pair needs a connection to this computer. */
  uses(computerId: string): boolean { return this.snapshot.pairs.some((p) => p.computerId === computerId && !p.paused); }

  /** The desktop app gives the store its connections once the computers are loaded. */
  attach(deps: Deps): Promise<void> {
    this.deps = deps;
    return this.load();
  }

  private load(): Promise<void> {
    this.loading ??= (async () => {
      const bridge = native();
      if (!bridge) { this.set({ ready: true, supported: false }); return; }
      const saved = await bridge.folderSync('load', { key: 'pairs' }).catch(() => null);
      const pairs = parsePairs(saved);
      try { this.host = String((await bridge.folderSync('host') as { name?: unknown })?.name || this.host); } catch { /* Keep the default. */ }
      this.set({ ready: true, supported: true, pairs, speedLimit: parseSpeedLimit(saved), status: Object.fromEntries(pairs.map((p) => [p.id, initialStatus()])) });
      this.refresh();
    })();
    return this.loading;
  }

  /** Runs a pair while its computer is paired; called when the computers change. */
  refresh(): void {
    if (!this.deps) return;
    for (const pair of this.snapshot.pairs) {
      const paired = Boolean(this.deps.computer(pair.computerId));
      if (paired && !this.engines.has(pair.id)) this.startEngine(pair);
      if (!paired && this.engines.has(pair.id)) this.stopEngine(pair.id);
    }
  }

  private startEngine(pair: SyncPair) {
    const previous = this.stopping.get(pair.id);
    if (previous) {
      // Taken now so refresh() does not start it twice; really started once the old engine has saved.
      this.engines.set(pair.id, PENDING);
      void previous.then(() => { if (this.engines.get(pair.id) === PENDING) { this.engines.delete(pair.id); if (this.snapshot.pairs.some((p) => p.id === pair.id)) this.startEngine(pair); } });
      return;
    }
    const bridge = native();
    if (!bridge) return;
    const id = pair.id;
    const engine = new SyncEngine(new LocalSide(pair.localId), new RemoteSide(() => this.deps?.channel(pair.computerId) ?? null, pair.guest ? null : pair.remoteRoot), {
      pair: () => this.snapshot.pairs.find((p) => p.id === id) ?? pair,
      loadBase: async () => parseBase(await bridge.folderSync('load', { key: `state-${id}` })),
      saveBase: async (saved) => { await bridge.folderSync('save', { key: `state-${id}`, text: serializeBase(saved) }); },
      hostName: () => this.host,
      onStatus: (status) => { if (this.engines.get(id) === engine) this.set({ status: { ...this.snapshot.status, [id]: status } }); },
      throttle: (bytes) => this.limiter.take(bytes),
      chunkBytes: () => this.limiter.chunkBytes(CHUNK_BYTES),
    });
    this.engines.set(id, engine);
    engine.start();
  }

  private stopEngine(id: string): Promise<void> {
    const engine = this.engines.get(id);
    this.engines.delete(id);
    if (!engine || engine === PENDING) return this.stopping.get(id) ?? Promise.resolve();
    const done = engine.stop().finally(() => { if (this.stopping.get(id) === done) this.stopping.delete(id); });
    this.stopping.set(id, done);
    return done;
  }

  private async savePairs(pairs: SyncPair[], speedLimit = this.snapshot.speedLimit) {
    const bridge = native();
    if (!bridge) throw new SyncError('unsupported', '这个版本的桌面应用不支持同步');
    await bridge.folderSync('save', { key: 'pairs', text: JSON.stringify({ version: 1, pairs, speedLimit }) });
    this.set({ pairs, speedLimit });
  }

  /** The speed limit through the server for all pairs together (bytes per second, 0: none); takes effect with the next chunk. */
  async setSpeedLimit(bytesPerSecond: number): Promise<void> {
    await this.savePairs(this.snapshot.pairs, Math.max(0, Math.floor(bytesPerSecond)));
  }

  /** The folder panel: a folder of this Mac the person picks; null when cancelled. */
  async pickFolder(message: string): Promise<LocalFolder | null> {
    const bridge = native();
    if (!bridge) return null;
    const chosen = await bridge.pickSyncFolder(message) as { id?: unknown; path?: unknown } | null;
    return chosen && isString(chosen.id) && isString(chosen.path) ? { id: chosen.id, path: chosen.path } : null;
  }

  /** A new folder under ~/Panecast 同步 for the pair. */
  async createFolder(name: string): Promise<LocalFolder> {
    const bridge = native();
    if (!bridge) throw new SyncError('unsupported', '这个版本的桌面应用不支持同步');
    const made = await bridge.folderSync('create', { name }) as { id?: unknown; path?: unknown };
    if (!isString(made?.id) || !isString(made.path)) throw new SyncError('sync_failed', '没能创建文件夹');
    return { id: made.id, path: made.path };
  }

  /** Why this pair cannot be added, or null. */
  conflict(computerId: string, remoteRoot: string | null, local: LocalFolder | null): string | null {
    for (const pair of this.snapshot.pairs) {
      if (local && overlaps(pair.localPath, local.path)) return `这台 Mac 上的「${local.path}」已经和别的文件夹同步了，或者和它互相包含`;
      if (pair.computerId === computerId && pair.remoteRoot === remoteRoot) return '这个文件夹已经在同步了';
    }
    return null;
  }

  async add(input: { computer: StoredComputer; remoteRoot: string | null; remoteLabel: string; local: LocalFolder; exclude?: string[]; maxBytes?: number }): Promise<SyncPair> {
    await this.load();
    const problem = this.conflict(input.computer.id, input.remoteRoot, input.local);
    if (problem) throw new SyncError('invalid_params', problem);
    const pair: SyncPair = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      computerId: input.computer.id, computerName: input.computer.share?.name ?? input.computer.name, guest: Boolean(input.computer.share),
      remoteRoot: input.computer.share ? null : input.remoteRoot, remoteLabel: input.remoteLabel, localId: input.local.id, localPath: input.local.path,
      exclude: input.exclude ?? [...DEFAULT_EXCLUDE], maxBytes: input.maxBytes ?? DEFAULT_MAX_BYTES, paused: false, createdAt: Date.now(),
    };
    await this.savePairs([...this.snapshot.pairs, pair]);
    this.set({ status: { ...this.snapshot.status, [pair.id]: initialStatus() } });
    this.refresh();
    return pair;
  }

  /** Stops syncing: the files stay on both computers. */
  async remove(pairId: string): Promise<void> {
    const pair = this.snapshot.pairs.find((p) => p.id === pairId);
    if (!pair) return;
    await this.stopEngine(pairId);
    await this.savePairs(this.snapshot.pairs.filter((p) => p.id !== pairId));
    const { [pairId]: _gone, ...status } = this.snapshot.status;
    this.set({ status });
    const bridge = native();
    await bridge?.folderSync('discard', { key: `state-${pairId}` }).catch(() => {});
    if (!this.snapshot.pairs.some((p) => p.localId === pair.localId)) await bridge?.folderSync('forget', { id: pair.localId }).catch(() => {});
    if (!this.uses(pair.computerId)) this.deps?.release(pair.computerId);
  }

  async update(pairId: string, patch: Partial<Pick<SyncPair, 'exclude' | 'maxBytes' | 'paused'>>): Promise<void> {
    await this.savePairs(this.snapshot.pairs.map((p) => p.id === pairId ? { ...p, ...patch } : p));
    this.engines.get(pairId)?.poke();
  }

  resolveHeld(pairId: string, choice: 'delete' | 'restore'): void { this.engines.get(pairId)?.resolveHeld(choice); }

  /** Looks again now, after the window came back or the connection returned. */
  wake(): void { for (const engine of this.engines.values()) engine.poke(); }

  async reveal(pairId: string): Promise<void> {
    const pair = this.snapshot.pairs.find((p) => p.id === pairId);
    if (pair) await native()?.revealSyncFolder(pair.localId);
  }

  /** A computer forgotten on this Mac: its pairs go too (the files stay). */
  async forgetComputer(computerId: string): Promise<void> {
    await this.load();
    for (const pair of this.snapshot.pairs.filter((p) => p.computerId === computerId)) await this.remove(pair.id);
  }
}

export const folderSync = new FolderSyncStore();

import { desktopBridge } from '../platform/desktop';
import type { RpcChannel } from '../session/terminalSession';
import type { Entry, FileState } from './plan';

/**
 * The two ends of a folder pair, the same operations on each: this Mac's
 * folder through the app (folder_sync.rs) and the other computer's through
 * the gateway (`sync.*`, relay-tmux/src/hub/folder-sync.mjs). Paths are
 * relative to the folder; `expect` is what the side should still hold.
 */
export type Scan = { entries: Entry[]; truncated: boolean; token?: string; unchanged?: boolean; root?: string };
/** `quarantine`: the file comes from a window someone shared (this Mac marks it as downloaded). */
/** `exec` null: keep the permissions the file there has. `encoding`: `deflate-raw` when `data` is compressed. */
export type WriteChunk = { path: string; uploadId: string; offset: number; data: string; encoding?: string; done: boolean; size: number; mtimeMs: number; exec: boolean | null; expect: FileState | null; quarantine?: boolean };
/** What a side says about itself: its largest file, the encodings its writes take, whether it moves files. */
export type SideInfo = { maxBytes: number | null; encodings: string[]; moves: boolean };
export interface SyncSide {
  scan(exclude: readonly string[], since?: string): Promise<Scan>;
  /** `accept`: encodings the receiving side takes; the chunk may come compressed (`encoding`). */
  read(path: string, offset: number, length: number, expect: FileState, accept?: readonly string[]): Promise<{ data: string; encoding?: string; state: FileState; done: boolean }>;
  /** Null until the last chunk; then the file's new state. */
  write(chunk: WriteChunk): Promise<FileState | null>;
  remove(path: string, expect: FileState | null, dir: boolean): Promise<'removed' | 'gone' | 'kept'>;
  mkdir(path: string): Promise<void>;
  hash(path: string, expect: FileState): Promise<string>;
  /** This Mac only: a conflicted copy takes a new name beside the file. */
  rename?(from: string, to: string, expect: FileState): Promise<void>;
  /** A file renamed or moved on the other side: moved here too, if it is still `expect`. Returns its state there. */
  move?(from: string, to: string, expect: FileState): Promise<FileState>;
  info?(): Promise<SideInfo>;
  /** The other computer only: whether its files cross the server now (not a direct LAN connection), where the speed limit applies. */
  viaServer?(): boolean;
}

export class SyncError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'SyncError'; }
}

/** The connection is down or slow: the round stops and starts again later. */
export const OFFLINE_CODES = new Set(['not_connected', 'send_failed', 'timeout', 'closed', 'offline']);

function asSyncError(error: unknown): SyncError {
  if (error instanceof SyncError) return error;
  const e = (error ?? {}) as { code?: unknown; message?: unknown };
  return new SyncError(typeof e.code === 'string' ? e.code : 'sync_failed', typeof e.message === 'string' && e.message ? e.message : String(error));
}

const wire = (state: FileState | null) => state ? { size: state.size, mtime_ms: state.mtimeMs } : null;
const stateOf = (value: { size?: unknown; mtime_ms?: unknown }): FileState => ({ size: Number(value.size) || 0, mtimeMs: Number(value.mtime_ms) || 0 });

export function parseEntries(value: unknown): Entry[] {
  if (!Array.isArray(value)) throw new SyncError('sync_failed', '文件列表格式不正确');
  return value.flatMap((item): Entry[] => {
    const e = (item ?? {}) as Record<string, unknown>;
    if (typeof e.path !== 'string' || !e.path || e.path.startsWith('/') || e.path.split('/').some((p) => !p || p === '.' || p === '..')) return [];
    if (e.dir === true) return [{ path: e.path, dir: true }];
    if (e.link === true) return [{ path: e.path, link: true }];
    if (typeof e.size !== 'number' || typeof e.mtime_ms !== 'number') return [];
    return [{ path: e.path, size: e.size, mtimeMs: e.mtime_ms, ...(e.exec === true ? { exec: true } : {}), ...(e.linked === true ? { linked: true } : {}) }];
  });
}

const SCAN_TIMEOUT_MS = 60_000;
const CHUNK_TIMEOUT_MS = 90_000;

/** The other computer's folder. `root`: its absolute path for the owner; null for a guest (the shared folder). */
export class RemoteSide implements SyncSide {
  /** The last listing the gateway sent, by its id: the next scan asks only for what changed since. */
  private listing: { id: string; key: string; entries: Map<string, Entry> } | null = null;

  constructor(private readonly channel: () => RpcChannel | null, private readonly root: string | null) {}

  private async call<T>(method: string, params: Record<string, unknown>, timeoutMs = CHUNK_TIMEOUT_MS): Promise<T> {
    const channel = this.channel();
    if (!channel || !channel.isOpen) throw new SyncError('offline', '还没有连上电脑');
    try { return await channel.call<T>(method, { ...(this.root ? { root: this.root } : {}), ...params }, timeoutMs); }
    catch (error) { throw asSyncError(error); }
  }

  async scan(exclude: readonly string[], since?: string): Promise<Scan> {
    const key = JSON.stringify(exclude);
    const base = this.listing?.key === key ? this.listing.id : undefined;
    let r: Record<string, unknown>;
    try { r = await this.call<Record<string, unknown>>('sync.scan', { exclude: [...exclude], ...(since ? { since } : {}), ...(base ? { base } : {}) }, SCAN_TIMEOUT_MS); }
    catch (error) { this.listing = null; throw error; }
    const token = typeof r.token === 'string' ? r.token : undefined;
    const root = typeof r.root === 'string' ? r.root : undefined;
    if (r.unchanged === true) return { entries: [], truncated: false, unchanged: true, token, root };
    let entries: Entry[];
    if (r.same === true && this.listing && r.listing === this.listing.id) entries = [...this.listing.entries.values()];
    else if (Array.isArray(r.changed) && this.listing && r.base === this.listing.id) {
      const next = new Map(this.listing.entries);
      for (const path of Array.isArray(r.removed) ? r.removed : []) if (typeof path === 'string') next.delete(path);
      for (const entry of parseEntries(r.changed)) next.set(entry.path, entry);
      entries = [...next.values()];
    } else if (Array.isArray(r.entries)) entries = parseEntries(r.entries);
    else { this.listing = null; throw new SyncError('sync_failed', '文件列表格式不正确'); }
    this.listing = typeof r.listing === 'string' && r.truncated !== true ? { id: r.listing, key, entries: new Map(entries.map((e) => [e.path, e])) } : null;
    return { entries, truncated: r.truncated === true, token, root };
  }

  async read(path: string, offset: number, length: number, expect: FileState, accept?: readonly string[]) {
    const r = await this.call<Record<string, unknown>>('sync.read', { path, offset, length, expect: wire(expect), ...(accept?.length ? { accept: [...accept] } : {}) });
    if (typeof r.data_base64 !== 'string') throw new SyncError('sync_failed', '读取结果格式不正确');
    return { data: r.data_base64, ...(typeof r.encoding === 'string' ? { encoding: r.encoding } : {}), state: stateOf(r), done: r.done === true };
  }

  async write(c: WriteChunk) {
    const r = await this.call<Record<string, unknown>>('sync.write', { path: c.path, upload_id: c.uploadId, offset: c.offset, data_base64: c.data, done: c.done,
      size: c.size, mtime_ms: c.mtimeMs, exec: c.exec, expect: wire(c.expect), ...(c.encoding ? { encoding: c.encoding } : {}) });
    return c.done ? stateOf(r) : null;
  }

  async move(from: string, to: string, expect: FileState) {
    return stateOf(await this.call<Record<string, unknown>>('sync.move', { from, to, expect: wire(expect) }));
  }

  async remove(path: string, expect: FileState | null, dir: boolean) {
    const r = await this.call<Record<string, unknown>>('sync.remove', { path, ...(dir ? { dir: true } : { expect: wire(expect) }) });
    return r.kept === true ? 'kept' : r.gone === true ? 'gone' : 'removed';
  }

  async mkdir(path: string) { await this.call('sync.mkdir', { path }); }

  async hash(path: string, expect: FileState) {
    const r = await this.call<Record<string, unknown>>('sync.hash', { path, expect: wire(expect) }, 300_000);
    return String(r.sha256);
  }

  viaServer() {
    const channel = this.channel() as (RpcChannel & { transport?: unknown }) | null;
    return channel?.transport !== 'lan';
  }

  async info(): Promise<SideInfo> {
    const r = await this.call<Record<string, unknown>>('sync.info', {}, SCAN_TIMEOUT_MS);
    const list = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    return { maxBytes: typeof r.max_file_bytes === 'number' && r.max_file_bytes > 0 ? r.max_file_bytes : null, encodings: list(r.encodings), moves: list(r.features).includes('move') };
  }
}

type Bridge = { folderSync(op: string, args?: Record<string, unknown>): Promise<unknown> };
const bridge = (): Bridge => {
  const desktop = desktopBridge() as unknown as Partial<Bridge> | null;
  if (!desktop?.folderSync) throw new SyncError('unsupported', '这个版本的桌面应用不支持同步');
  return desktop as Bridge;
};

/** A folder of this Mac, named by the id the folder panel gave it. */
export class LocalSide implements SyncSide {
  constructor(private readonly id: string, private readonly native: () => Bridge = bridge) {}

  private async op<T>(op: string, args: Record<string, unknown>): Promise<T> {
    try { return await this.native().folderSync(op, { id: this.id, ...args }) as T; }
    catch (error) { throw asSyncError(error); }
  }

  async scan(exclude: readonly string[]): Promise<Scan> {
    const r = await this.op<Record<string, unknown>>('scan', { exclude: [...exclude] });
    return { entries: parseEntries(r.entries), truncated: r.truncated === true, root: typeof r.root === 'string' ? r.root : undefined };
  }

  async read(path: string, offset: number, length: number, expect: FileState, accept?: readonly string[]) {
    const r = await this.op<Record<string, unknown>>('read', { path, offset, length, expect: wire(expect), ...(accept?.length ? { accept: [...accept] } : {}) });
    return { data: String(r.data_base64), ...(typeof r.encoding === 'string' ? { encoding: r.encoding } : {}), state: stateOf(r), done: r.done === true };
  }

  async write(c: WriteChunk) {
    const r = await this.op<Record<string, unknown>>('write', { path: c.path, upload_id: c.uploadId, offset: c.offset, data_base64: c.data, done: c.done,
      size: c.size, mtime_ms: c.mtimeMs, exec: c.exec === true, quarantine: c.quarantine === true, expect: wire(c.expect), ...(c.encoding ? { encoding: c.encoding } : {}) });
    return c.done ? stateOf(r) : null;
  }

  async remove(path: string, expect: FileState | null, dir: boolean) {
    const r = await this.op<Record<string, unknown>>('remove', { path, dir, expect: wire(expect) });
    return r.kept === true ? 'kept' : r.gone === true ? 'gone' : 'removed';
  }

  async mkdir(path: string) { await this.op('mkdir', { path }); }

  async hash(path: string, expect: FileState) {
    return String((await this.op<Record<string, unknown>>('hash', { path, expect: wire(expect) })).sha256);
  }

  async rename(from: string, to: string, expect: FileState) { await this.op('rename', { from, to, expect: wire(expect) }); }

  async move(from: string, to: string, expect: FileState) { return stateOf(await this.op<Record<string, unknown>>('rename', { from, to, expect: wire(expect) })); }

  /** This app's own side: compressed chunks and moves, no size limit beyond its own. */
  async info(): Promise<SideInfo> { return { maxBytes: null, encodings: ['deflate-raw'], moves: true }; }
}

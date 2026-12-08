import { fork } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, open, readdir, realpath, rm, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { RpcError } from '../tmux.mjs';

/**
 * Folder sync (`sync.*`): a desktop app keeps a folder of its own computer
 * and a folder of this one the same, in both directions. The app decides
 * what to copy (client/src/sync); the gateway lists, reads, writes and moves
 * to the Trash, each change checked against what the app saw (`expect`), so
 * a file changed here in between is never overwritten or deleted.
 *
 * - The owner names any folder under the home folder (not the home folder
 *   itself or one holding keys and settings).
 * - A guest syncs the shared folder and nothing else. Its Claude can write
 *   there, make links and swap folders for links at any moment, so the
 *   folders are touched only by a process of their own
 *   (folder-sync-worker.mjs) that stands in each folder before naming
 *   anything in it. Files with more than one hard link are left alone, and
 *   hidden names (.claude, .git) are neither listed nor written.
 *
 * Links are never followed for anyone (they are listed as such, so the app
 * does not take them for deleted files). A file arrives in chunks in the
 * gateway's own folder, is copied into a new hidden file beside its place
 * and renamed over it, so nobody sees half a file.
 */
export const SYNC_PROTOCOL = 1;
/** What one sync.read returns at most, and what the app sends per sync.write. */
export const SYNC_CHUNK_BYTES = 1024 * 1024;
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_SYNC_ENTRIES = 20_000;
export const MAX_SYNC_FILE_BYTES = { owner: 100 * 1024 * 1024, guest: 50 * 1024 * 1024 };
const MAX_PATTERNS = 100;
const TEMP = /^\.panecast-sync-/;
const UPLOAD_ID = /^[A-Za-z0-9_-]{8,64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** Chunks of a transfer nobody finished go after an hour, and the folder never holds more than this. */
const STALE_PART_MS = 3600 * 1000;
const MAX_PARTS_BYTES = 256 * 1024 * 1024;
/** The gateway's own trash (where the Trash refuses) keeps a month. */
const TRASH_DAYS = 30;
const PROTECTED = ['.ssh', '.cmuxremote', '.claude', '.config', '.aws', '.gnupg', 'Library', '.Trash'];

const forbidden = (guest) => new RpcError('forbidden', guest ? '只能同步分享目录里的文件' : '不能同步这个位置');

/** Name patterns as .gitignore writes them for names: `*` and `?`, no folders. */
export function nameMatcher(patterns) {
  if (patterns === undefined || patterns === null) return () => false;
  if (!Array.isArray(patterns) || patterns.length > MAX_PATTERNS) throw new RpcError('invalid_params', '排除规则无效');
  const expressions = patterns.map((pattern) => {
    if (typeof pattern !== 'string' || !pattern || pattern.length > 200 || pattern.includes('/')) throw new RpcError('invalid_params', '排除规则无效');
    return new RegExp(`^${[...pattern].map((c) => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('')}$`, 'u');
  });
  return (name) => expressions.some((expression) => expression.test(name));
}

/** A folder the owner may sync: an existing directory under home, or on another disk, never one holding keys or settings. */
export async function ownerSyncRoot(requested, home = homedir()) {
  if (typeof requested !== 'string' || !requested || requested.length > 4096 || requested.includes('\0')) throw new RpcError('invalid_params', '请选择要同步的文件夹');
  const path = requested === '~' ? home : requested.startsWith('~/') ? join(home, requested.slice(2)) : requested;
  if (!isAbsolute(path)) throw new RpcError('invalid_params', '同步的文件夹要写完整路径');
  let real;
  try { real = await realpath(resolve(path)); } catch { throw new RpcError('not_found', '电脑上没有这个文件夹'); }
  const info = await stat(real);
  if (!info.isDirectory()) throw new RpcError('invalid_params', '这不是文件夹');
  const realHome = await realpath(home);
  const inside = (parent) => { const rel = relative(parent, real); return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel); };
  if (!inside(realHome) && !inside('/Volumes')) throw new RpcError('forbidden', '只能同步个人文件夹或外接磁盘里的文件夹');
  const first = relative(realHome, real).split(sep)[0];
  if (inside(realHome) && PROTECTED.includes(first)) throw new RpcError('forbidden', `不能同步 ~/${first} 里的文件`);
  return real;
}

/** `path` relative to the root, as the app names it: no `.`, `..` or empty parts; for a guest no hidden ones. */
export function syncPath(path, guest) {
  if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0') || path.startsWith('/')) throw new RpcError('invalid_params', '文件路径无效');
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || TEMP.test(part) || (guest && part.startsWith('.')))) throw forbidden(guest);
  return parts;
}

function expectation(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.size) || value.size < 0 || !Number.isSafeInteger(value.mtime_ms)) throw new RpcError('invalid_params', '缺少文件状态');
  return { size: value.size, mtime_ms: value.mtime_ms };
}

/**
 * The worker process (folder-sync-worker.mjs) that does every file
 * operation, one at a time. Started on first use, again after it exits; it
 * keeps the gateway running only while a request waits.
 */
export class SyncWorker {
  /** `timeoutMs`: a call that takes longer (a stalled network disk) ends the worker; `maxPending`: calls waiting at most. */
  constructor({ script = new URL('./folder-sync-worker.mjs', import.meta.url), timeoutMs = 5 * 60_000, maxPending = 32 } = {}) {
    Object.assign(this, { script, timeoutMs, maxPending, child: null, pending: new Map(), next: 1 });
  }

  start() {
    if (this.child) return this.child;
    const child = fork(this.script, [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'json' });
    child.on('message', (message) => {
      const waiting = this.pending.get(message?.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.ok) waiting.resolve(message.result);
      else waiting.reject(new RpcError(message.error?.code ?? 'sync_failed', message.error?.message ?? '同步失败'));
      this.idle();
    });
    child.on('exit', () => {
      if (this.child === child) this.child = null;
      for (const waiting of this.pending.values()) { clearTimeout(waiting.timer); waiting.reject(new RpcError('sync_failed', '同步进程意外退出，请重试')); }
      this.pending.clear();
    });
    child.on('error', () => {});
    this.child = child;
    return child;
  }

  idle() {
    if (this.pending.size || !this.child) return;
    this.child.unref();
    this.child.channel?.unref();
  }

  call(op, request) {
    if (this.pending.size >= this.maxPending) return Promise.reject(new RpcError('busy', '同步请求太多，请稍后再试'));
    const child = this.start();
    child.ref();
    child.channel?.ref();
    const id = this.next++;
    return new Promise((resolve, reject) => {
      // Too slow: the worker is ended (every waiting call fails) and the next call starts a new one.
      const timer = setTimeout(() => { if (this.pending.has(id) && this.child === child) { this.child = null; child.kill('SIGKILL'); } }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      child.send({ id, op, request }, (error) => {
        if (!error || !this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new RpcError('sync_failed', '同步进程不可用，请重试'));
        this.idle();
      });
    });
  }

  dispose() { this.child?.kill(); this.child = null; }
}

export const syncWorker = new SyncWorker();
/** One worker per shared window: a guest's work never holds up the owner's or another guest's. */
const guestWorkers = new Map();
export function guestSyncWorker(shareId) {
  let worker = guestWorkers.get(shareId);
  if (!worker) guestWorkers.set(shareId, worker = new SyncWorker());
  return worker;
}

/**
 * One folder of this computer as a pair syncs it: `root` is its real path,
 * `parts` the gateway's own folder for chunks, `trash` its own trash.
 */
export class SyncFolder {
  constructor({ root, guest = false, parts, trash, home = homedir(), maxFileBytes, worker = syncWorker } = {}) {
    Object.assign(this, { root, guest, parts, trash, home, worker, maxFileBytes: maxFileBytes ?? MAX_SYNC_FILE_BYTES[guest ? 'guest' : 'owner'] });
  }

  request(extra) { return { root: this.root, guest: this.guest, maxFileBytes: this.maxFileBytes, ...extra }; }

  /** Every file and folder under the root; links listed as such, hidden temp files and excluded names left out. */
  scan({ exclude } = {}) {
    nameMatcher(exclude);
    return this.worker.call('scan', this.request({ exclude: exclude ?? [] }));
  }

  /** `accept`: encodings the app takes (`deflate-raw`); a chunk worth compressing comes compressed. */
  read(path, { offset = 0, length = SYNC_CHUNK_BYTES, expect, accept } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || length > MAX_CHUNK_BYTES) throw new RpcError('invalid_params', '读取范围无效');
    return this.worker.call('read', this.request({ parts: syncPath(path, this.guest), offset, length, expect: expectation(expect), accept: Array.isArray(accept) ? accept.filter((e) => e === 'deflate-raw') : [] }));
  }

  /** Moves a file to a new place in the folder (renamed or moved on the other side) if it is still `expect`. */
  move(from, to, expect) {
    return this.worker.call('move', this.request({ from: syncPath(from, this.guest), to: syncPath(to, this.guest), expect: expectation(expect), staging: this.parts }));
  }

  hash(path, expect) { return this.worker.call('hash', this.request({ parts: syncPath(path, this.guest), expect: expectation(expect) })); }

  mkdir(path) { return this.worker.call('mkdir', this.request({ parts: syncPath(path, this.guest) })); }

  /**
   * One chunk of a file on its way here. Chunks collect in the gateway's own
   * folder; with the last one the file takes its place if what is there is
   * still `expect` (null: nothing). A failed chunk drops what came before.
   */
  async write(p) {
    const parts = syncPath(p.path, this.guest);
    if (typeof p.upload_id !== 'string' || !UPLOAD_ID.test(p.upload_id) || !Number.isSafeInteger(p.offset) || p.offset < 0) throw new RpcError('invalid_params', '上传参数无效');
    const part = join(this.parts, `${p.upload_id}.part`);
    try {
      if (typeof p.data_base64 !== 'string' || p.data_base64.length > Math.ceil(MAX_CHUNK_BYTES / 3) * 4 || !BASE64.test(p.data_base64)) throw new RpcError('invalid_params', '文件数据无效');
      let data = Buffer.from(p.data_base64, 'base64');
      if (p.encoding === 'deflate-raw') {
        // Never more than one chunk once inflated.
        try { data = inflateRawSync(data, { maxOutputLength: MAX_CHUNK_BYTES }); } catch { throw new RpcError('invalid_params', '文件数据无效'); }
      } else if (p.encoding !== undefined && p.encoding !== null) throw new RpcError('invalid_params', '不支持这种编码');
      if (p.offset + data.length > this.maxFileBytes) throw new RpcError('too_large', '文件太大，不同步');
      await mkdir(this.parts, { recursive: true, mode: 0o700 });
      if (p.offset === 0) await sweepParts(this.parts);
      else {
        const size = await stat(part).then((info) => info.size, () => null);
        if (size !== p.offset) throw new RpcError('upload_failed', '传输中断了，请重试');
      }
      const writer = await open(part, p.offset === 0 ? 'w' : 'a', 0o600);
      try { await writer.write(data); } finally { await writer.close(); }
      const received = p.offset + data.length;
      if (p.done !== true) return { received };
      if (received !== p.size) throw new RpcError('upload_failed', '文件大小不对，请重试');
      if (!Number.isSafeInteger(p.mtime_ms) || p.mtime_ms < 0) throw new RpcError('invalid_params', '缺少修改时间');
      const placed = await this.worker.call('place', this.request({ parts, part, expect: expectation(p.expect), mtimeMs: p.mtime_ms, exec: p.exec === null ? null : p.exec === true, uploadId: p.upload_id }));
      await unlink(part).catch(() => {});
      return placed;
    } catch (error) {
      await unlink(part).catch(() => {});
      throw error;
    }
  }

  /** Moves a file to the Trash if it is still `expect`, or removes an empty folder (`dir`). */
  async remove(path, { expect, dir = false } = {}) {
    const parts = syncPath(path, this.guest);
    if (this.trash) await pruneTrash(this.trash);
    return this.worker.call('remove', this.request({ parts, expect: dir ? null : expectation(expect), dir, home: this.home, gatewayTrash: this.trash }));
  }
}

/** Old chunks go, and the folder stays under its size: oldest first. */
async function sweepParts(parts) {
  const now = Date.now();
  const files = [];
  for (const entry of await readdir(parts).catch(() => [])) {
    const path = join(parts, entry);
    const info = await stat(path).catch(() => null);
    if (!info) continue;
    if (now - info.mtimeMs > STALE_PART_MS) await unlink(path).catch(() => {});
    else files.push({ path, size: info.size, mtime: info.mtimeMs });
  }
  let total = files.reduce((sum, f) => sum + f.size, 0);
  for (const file of files.sort((a, b) => a.mtime - b.mtime)) {
    if (total <= MAX_PARTS_BYTES) break;
    await unlink(file.path).catch(() => {});
    total -= file.size;
  }
}

async function pruneTrash(trash) {
  const oldest = new Date(Date.now() - TRASH_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const day of await readdir(trash).catch(() => [])) if (/^\d{4}-\d\d-\d\d$/.test(day) && day < oldest) await rm(join(trash, day), { recursive: true, force: true }).catch(() => {});
}

/** What tells two listings of one entry apart. */
const signature = (e) => e.dir ? 'd' : e.link ? 'l' : `${e.size}:${e.mtime_ms}:${e.exec ? 1 : 0}:${e.linked ? 1 : 0}`;

/**
 * The last few listings of each folder as sent, by id: an app that names
 * the one it has gets only what changed since (`changed`, `removed`), or
 * `same`. Forgotten on restart, and then the app gets the whole listing.
 */
export class SyncListings {
  constructor({ perFolder = 4, folders = 64 } = {}) { Object.assign(this, { perFolder, max: folders, folders: new Map() }); }

  answer(key, entries, base) {
    let folder = this.folders.get(key);
    if (folder) this.folders.delete(key); else folder = new Map();
    this.folders.set(key, folder);
    while (this.folders.size > this.max) this.folders.delete(this.folders.keys().next().value);
    const now = new Map(entries.map((e) => [e.path, e]));
    const previous = typeof base === 'string' ? folder.get(base) : undefined;
    const keep = (id) => { folder.delete(id); folder.set(id, now); while (folder.size > this.perFolder) folder.delete(folder.keys().next().value); };
    if (previous) {
      const changed = entries.filter((e) => { const before = previous.get(e.path); return !before || signature(before) !== signature(e); });
      const removed = [...previous.keys()].filter((path) => !now.has(path));
      if (!changed.length && !removed.length) { keep(base); return { listing: base, same: true }; }
      const id = randomUUID().slice(0, 12);
      keep(id);
      return { listing: id, base, changed, removed };
    }
    const id = randomUUID().slice(0, 12);
    keep(id);
    return { listing: id, entries };
  }
}

export const syncListings = new SyncListings();

/**
 * Tells whether a folder changed since the app last listed it, so an
 * unchanged one costs a token instead of a listing. One watcher per folder
 * across connections; an idle one closes. Without a watcher every scan lists.
 */
export class SyncWatchers {
  constructor({ idleMs = 5 * 60_000, max = 32, watchImpl = watch } = {}) {
    Object.assign(this, { idleMs, max, watchImpl, folders: new Map() });
  }

  /** The folder's current token, or null when it cannot be watched. */
  token(root) {
    let entry = this.folders.get(root);
    // A watcher that failed is set up again; until it works every scan lists.
    if (entry?.broken) { this.close(root); entry = undefined; }
    if (!this.timer) { this.timer = setInterval(() => this.sweep(), 60_000); this.timer.unref?.(); }
    if (!entry) {
      if (this.folders.size >= this.max) this.close([...this.folders.entries()].sort((a, b) => a[1].used - b[1].used)[0][0]);
      entry = { id: randomUUID().slice(0, 8), version: 0, used: Date.now(), watcher: null, broken: false };
      try {
        entry.watcher = this.watchImpl(root, { recursive: true, persistent: false }, () => { entry.version++; });
        entry.watcher.on?.('error', () => { entry.broken = true; });
      } catch { entry.broken = true; }
      this.folders.set(root, entry);
    }
    entry.used = Date.now();
    this.sweep();
    return entry.broken ? null : `${entry.id}.${entry.version}`;
  }

  sweep() {
    const now = Date.now();
    for (const [root, entry] of this.folders) if (now - entry.used > this.idleMs) this.close(root);
  }

  close(root) {
    const entry = this.folders.get(root);
    this.folders.delete(root);
    try { entry?.watcher?.close(); } catch { /* Already closed. */ }
  }

  dispose() { clearInterval(this.timer); this.timer = null; for (const root of [...this.folders.keys()]) this.close(root); }
}

export const syncWatchers = new SyncWatchers();

/**
 * `sync.*` for one folder (`folder`, a SyncFolder). `since`: the token of
 * the app's last listing; an unchanged folder answers `{unchanged: true}`.
 */
export async function syncDispatch(method, p, folder, { watchers = syncWatchers, listings = syncListings } = {}) {
  if (method === 'sync.scan') {
    // Taken before listing: a change while listing makes the next scan list again.
    const token = watchers.token(folder.root);
    if (token && typeof p.since === 'string' && p.since === token) return { root: folder.root, token, unchanged: true };
    const { entries, truncated } = await folder.scan({ exclude: p.exclude });
    if (truncated) return { root: folder.root, ...(token ? { token } : {}), entries, truncated: true };
    // Only what changed since the listing the app has (`base`), when this gateway still has it too.
    const key = `${folder.guest ? 'guest' : 'owner'}\n${folder.root}\n${JSON.stringify(p.exclude ?? [])}`;
    return { root: folder.root, ...(token ? { token } : {}), ...listings.answer(key, entries, p.base) };
  }
  if (method === 'sync.read') return folder.read(p.path, { offset: p.offset, length: p.length, expect: p.expect, accept: p.accept });
  if (method === 'sync.move') return folder.move(p.from, p.to, p.expect);
  if (method === 'sync.hash') return folder.hash(p.path, p.expect);
  if (method === 'sync.write') return folder.write(p);
  if (method === 'sync.remove') return folder.remove(p.path, { expect: p.expect, dir: p.dir === true });
  if (method === 'sync.mkdir') return folder.mkdir(p.path);
  throw new RpcError('method_not_found', '不支持这个同步操作');
}

/** `encodings`: what sync.write takes besides plain chunks; `features`: listings since a base, moves. */
export const syncInfo = (folder, extra = {}) => ({ protocol: SYNC_PROTOCOL, chunk_bytes: SYNC_CHUNK_BYTES, max_file_bytes: folder?.maxFileBytes ?? MAX_SYNC_FILE_BYTES.owner,
  encodings: ['deflate-raw'], features: ['listing', 'move'], ...extra });

/** The gateway's own folders for a pair's chunks and for files the Trash would not take. */
export function syncDirectories(stateDirectory, owner) {
  const base = join(stateDirectory ?? join(homedir(), '.cmuxremote', 'hub'), 'sync');
  return { parts: join(base, 'parts', owner), trash: join(base, 'trash') };
}


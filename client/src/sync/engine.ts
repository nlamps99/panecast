import { conflictName, heldDeletions, planSync, type Action, type BaseEntry, type FileState, type Side, type Skipped, DEFAULT_EXCLUDE, DEFAULT_MAX_BYTES } from './plan';
import { OFFLINE_CODES, SyncError, type Scan, type SideInfo, type SyncSide } from './sides';

/**
 * One folder pair kept in sync: a round lists both folders, plans
 * (plan.ts) and carries the plan out one file at a time, then waits a few
 * seconds and looks again. The gateway answers an unchanged folder with a
 * token, so an idle pair costs one small request per round.
 *
 * What both sides held after each copy is the base the next round compares
 * against; it is saved as the round goes, so an interrupted first sync
 * resumes instead of starting over.
 */
export type SyncPair = {
  id: string;
  computerId: string;
  /** The other computer's name, for conflicted copies coming from it. */
  computerName: string;
  /** A shared window's folder (the guest's key reaches nothing else). */
  guest: boolean;
  /** The folder on the other computer (absolute); null for a shared window's folder. */
  remoteRoot: string | null;
  remoteLabel: string;
  /** This Mac's folder, by the id the app gave it, and its path to show. */
  localId: string;
  localPath: string;
  exclude: string[];
  maxBytes: number;
  paused: boolean;
  createdAt: number;
};

/** `copy`: a conflicted copy's name; `from`: where a moved file was. */
export type SyncActivity = { at: number; kind: 'up' | 'down' | 'deleted-here' | 'deleted-there' | 'conflict' | 'moved-here' | 'moved-there'; path: string; copy?: string; from?: string };
export type PairStatus = {
  phase: 'starting' | 'syncing' | 'idle' | 'paused' | 'offline' | 'error' | 'confirm';
  message: string | null;
  current: { path: string; direction: 'up' | 'down'; done: number; total: number } | null;
  /** This round's changes: done of total, and the bytes of the files it copies. `first`: nothing synced before. */
  progress: { first: boolean; done: number; total: number; bytesDone: number; bytesTotal: number; startedAt: number } | null;
  /** Changes left in this round. */
  remaining: number;
  lastSyncedAt: number | null;
  files: number;
  skipped: Skipped[];
  /** Deletions waiting for the person, per side. */
  held: Record<Side, number> | null;
  errors: { path: string; message: string }[];
  recent: SyncActivity[];
};

/** What a pair keeps between rounds and launches: both folders' state after the last sync, and where the folders really are. */
export type SavedBase = { entries: Map<string, BaseEntry>; roots: { local?: string; remote?: string } };

export type EngineHooks = {
  pair(): SyncPair;
  loadBase(): Promise<SavedBase | null>;
  saveBase(saved: SavedBase): Promise<void>;
  /** This Mac's name, for its conflicted copies. */
  hostName(): string;
  onStatus(status: PairStatus): void;
  now?: () => number;
  idleMs?: number;
  /** A file gone from one side is deleted on the other only when it is still gone this much later (an editor saving by delete-and-write, a folder briefly unreadable). */
  confirmDeletionsMs?: number;
  /** Waits until `bytes` more may cross the server (the speed limit, shared by every pair). */
  throttle?(bytes: number): Promise<void>;
  /** Bytes per chunk: smaller under a low speed limit, so progress moves evenly. */
  chunkBytes?(): number;
};

export const CHUNK_BYTES = 1024 * 1024;
const NO_INFO: SideInfo = { maxBytes: null, encodings: [], moves: false };
const IDLE_MS = 4000;
const RECENT = 50;
const SAVE_EVERY_MS = 10_000;
const FULL_LISTING_MS = 60_000;
/** Nothing changed on either side for this long: the other computer is asked less often (this Mac's folder is still looked at every round, which costs no network). */
const QUIET_AFTER_MS = 2 * 60_000;
const QUIET_REMOTE_MS = 30_000;
const CONFIRM_DELETIONS_MS = 2000;

export const initialStatus = (): PairStatus => ({ phase: 'starting', message: null, current: null, progress: null, remaining: 0, lastSyncedAt: null, files: 0,
  skipped: [], held: null, errors: [], recent: [] });

/** Bytes in a base64 string. */
/** What a listing holds, to tell at a glance whether anything changed. */
const signatureOf = (entries: readonly { path: string; dir?: boolean; size?: number; mtimeMs?: number; link?: boolean }[]) =>
  entries.map((e) => `${e.path}\u0000${e.dir ? 'd' : e.link ? 'l' : `${e.size}:${e.mtimeMs}`}`).sort().join('\u0001');
const decodedLength = (data: string) => data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
const randomId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

function problem(error: SyncError): string {
  if (error.code === 'method_not_found') return '对方电脑上的 Panecast 需要更新，才能同步文件夹';
  if (error.code === 'unsupported') return error.message || '对方电脑暂不支持同步文件夹';
  if (error.code === 'too_many' || error.code === 'root_moved') return error.message;
  return error.message || '同步出错了';
}

export class SyncEngine {
  private base = new Map<string, BaseEntry>();
  private status: PairStatus = initialStatus();
  private stopped = false;
  private wake: (() => void) | null = null;
  private remoteToken: string | undefined;
  private lastRemote: Scan['entries'] | null = null;
  /** The other folder changed by this round (or not listed in full for a while): list it whole next time. */
  private remoteTouched = true;
  private listedAt = 0;
  private failures = 0;
  private trouble = new Map<string, { until: number; attempts: number; message: string }>();
  /** The person's answer, for the held deletions they were shown (`key`); a different set is asked again. */
  private approval: { choice: 'delete' | 'restore'; key: string } | null = null;
  private heldKey = '';
  /** Deletions seen once and when: carried out when still due a moment later. */
  private gone = new Map<string, number>();
  private soon = false;
  private roots: SavedBase['roots'] = {};
  /** What the other side said about itself (sync.info); asked until it answers. */
  private remoteInfo: SideInfo | null = null;
  private localInfo: SideInfo | null = null;
  /** Moves that failed: those files are copied and deleted instead. */
  private noMove = new Set<string>();
  private movesOff = false;
  private dirty = false;
  private savedAt = 0;
  private running: Promise<void> | null = null;
  /** File bytes sent across so far, compressed as they went (for tests and the record). */
  sent = 0;
  private localSignature = '';
  private remoteSignature = '';
  private activeAt = 0;
  private remoteAskedAt = 0;

  constructor(private readonly local: SyncSide, private readonly remote: SyncSide, private readonly hooks: EngineHooks) {}

  get current(): PairStatus { return this.status; }

  start(): void {
    if (this.running) return;
    this.running = this.loop().catch(() => {});
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.poke();
    await this.running;
    if (this.dirty) await this.save();
  }

  /** Looks again now (the connection came back, a setting changed). */
  poke(): void { const wake = this.wake; this.wake = null; wake?.(); }

  /** The person's answer to held deletions: carry them out, or bring the files back. */
  resolveHeld(choice: 'delete' | 'restore'): void { this.approval = { choice, key: this.heldKey }; this.poke(); }

  private now() { return this.hooks.now?.() ?? Date.now(); }

  private set(patch: Partial<PairStatus>) {
    this.status = { ...this.status, ...patch };
    this.hooks.onStatus(this.status);
  }

  private note(activity: Omit<SyncActivity, 'at'>) {
    this.set({ recent: [{ at: this.now(), ...activity }, ...this.status.recent].slice(0, RECENT) });
  }

  private wait(ms: number): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.wake = null; resolve(); }, ms);
      this.wake = () => { clearTimeout(timer); resolve(); };
    });
  }

  private async loop(): Promise<void> {
    const saved = await this.hooks.loadBase().catch(() => null);
    this.base = saved?.entries ?? new Map();
    this.roots = saved?.roots ?? {};
    while (!this.stopped) {
      if (this.hooks.pair().paused) {
        this.set({ phase: 'paused', current: null, progress: null, remaining: 0 });
        await this.wait(60_000);
        continue;
      }
      let worked = false;
      try {
        worked = await this.round();
        this.failures = 0;
      } catch (error) {
        const e = error instanceof SyncError ? error : new SyncError('sync_failed', String(error));
        this.failures++;
        this.set(OFFLINE_CODES.has(e.code) ? { phase: 'offline', message: null, current: null, progress: null } : { phase: 'error', message: problem(e), current: null, progress: null });
      }
      if (this.dirty) await this.save();
      // Offline costs nothing to check again (no request leaves); other errors wait longer each time.
      const backoff = this.status.phase === 'offline' ? 5000 : Math.min(60_000, 5000 * 2 ** Math.max(0, this.failures - 1));
      const due = this.soon ? (this.hooks.confirmDeletionsMs ?? CONFIRM_DELETIONS_MS) + 200 : this.hooks.idleMs ?? IDLE_MS;
      await this.wait(this.failures ? backoff : worked ? 300 : Math.min(due, this.hooks.idleMs ?? IDLE_MS));
    }
  }

  private async save() {
    this.dirty = false;
    this.savedAt = this.now();
    await this.hooks.saveBase({ entries: this.base, roots: this.roots }).catch(() => { this.dirty = true; });
  }

  /** One round; true when it changed something (another round follows at once). */
  async round(): Promise<boolean> {
    const pair = this.hooks.pair();
    // A shared window's gateway never lists or writes hidden names: leave them out on this side too.
    const exclude = [...(pair.exclude ?? DEFAULT_EXCLUDE), ...(pair.guest ? ['.*'] : [])];
    // Asked until it answers (right after launch the connection may not be up yet); an old gateway that does not know sync.info: plain chunks, no moves.
    if (!this.remoteInfo) {
      try { this.remoteInfo = this.remote.info ? await this.remote.info() : NO_INFO; }
      catch (error) { if ((error as { code?: unknown }).code === 'method_not_found') this.remoteInfo = NO_INFO; }
    }
    this.localInfo ??= this.local.info ? await this.local.info().catch(() => NO_INFO) : NO_INFO;
    // The token saves listing an unchanged folder; it is not trusted right after this engine wrote there
    // (the folder's watcher reports a moment later), nor for longer than a minute.
    const trustToken = this.lastRemote && !this.remoteTouched && this.now() - this.listedAt < FULL_LISTING_MS;
    const localScan = await this.local.scan(exclude);
    // Quiet for a while: if this Mac's folder is as it was, the other computer is asked only every 30 s.
    const localSignature = signatureOf(localScan.entries), started = this.now();
    if (this.activeAt === 0) this.activeAt = started;
    const quiet = started - this.activeAt >= QUIET_AFTER_MS;
    if (quiet && this.lastRemote && !this.approval && localSignature === this.localSignature && started - this.remoteAskedAt < QUIET_REMOTE_MS) return false;
    this.remoteAskedAt = started;
    const remoteFirst = await this.remote.scan(exclude, trustToken ? this.remoteToken : undefined);
    const remoteScan = remoteFirst.unchanged && !this.lastRemote ? await this.remote.scan(exclude) : remoteFirst;
    if (!remoteScan.unchanged) { this.remoteTouched = false; this.listedAt = this.now(); }
    if (localScan.truncated || remoteScan.truncated) throw new SyncError('too_many', '文件夹里的文件太多（超过 2 万个），请排除一些子文件夹');
    const remoteEntries = remoteScan.unchanged ? this.lastRemote! : remoteScan.entries;
    const remoteSignature = remoteScan.unchanged ? this.remoteSignature : signatureOf(remoteEntries);
    if (localSignature !== this.localSignature || remoteSignature !== this.remoteSignature) this.activeAt = started;
    this.localSignature = localSignature;
    this.remoteSignature = remoteSignature;
    // The base belongs to these two folders: if either side's folder is now another one (a link pointed elsewhere), stop.
    for (const [side, scan] of [['local', localScan], ['remote', remoteScan]] as const) {
      if (!scan.root) continue;
      if (this.roots[side] && this.roots[side] !== scan.root && this.base.size) {
        throw new SyncError('root_moved', `${side === 'local' ? '这台 Mac 上' : '对方电脑上'}的文件夹换了位置（现在是 ${scan.root}），为了安全暂停同步。请停止同步后重新添加`);
      }
      if (this.roots[side] !== scan.root) { this.roots[side] = scan.root; this.dirty = true; }
    }
    const baseFiles = [...this.base.values()].filter((b) => !('dir' in b)).length;
    const maxBytes = Math.min(pair.maxBytes ?? DEFAULT_MAX_BYTES, this.remoteInfo?.maxBytes || Infinity);
    const moves = !this.movesOff && Boolean(this.remoteInfo?.moves && this.localInfo?.moves && this.remote.move && this.local.move);
    const plan = planSync({ local: localScan.entries, remote: remoteEntries, base: this.base, exclude, maxBytes, moves,
      noMove: (from, to) => this.noMove.has(`${from}\n${to}`) });
    let actions = plan.actions;
    // A deletion is carried out only when the file is still gone a moment later.
    const now = this.now(), confirmMs = this.hooks.confirmDeletionsMs ?? CONFIRM_DELETIONS_MS;
    const removals = new Set<string>();
    this.soon = false;
    actions = actions.filter((a) => {
      // A move waits as a deletion does: the old path must still be gone a moment later.
      if (a.kind !== 'delete' && a.kind !== 'rmdir' && a.kind !== 'move') return true;
      const key = `${a.side}\n${a.path}`;
      removals.add(key);
      const since = this.gone.get(key);
      if (since === undefined) this.gone.set(key, now);
      if (since !== undefined && now - since >= confirmMs) return true;
      this.soon = true;
      return confirmMs <= 0;
    });
    for (const key of [...this.gone.keys()]) if (!removals.has(key)) this.gone.delete(key);
    const held = heldDeletions(plan, baseFiles);
    // Every synced file gone from one side: more likely a folder unplugged, moved or swapped than emptied on purpose. Always ask.
    const synced = [...this.base].filter(([, b]) => !('dir' in b)).map(([path]) => path);
    const present = (entries: Scan['entries']) => { const paths = new Set(entries.map((e) => e.path)); return synced.some((path) => paths.has(path)); };
    if (synced.length > 1 && !present(remoteEntries)) held.local = plan.deletions.local;
    if (synced.length > 1 && !present(localScan.entries)) held.remote = plan.deletions.remote;
    let heldNow: Record<Side, number> | null = null;
    if (held.local || held.remote) {
      const onHeldSide = (a: Action) => (a.kind === 'delete' || a.kind === 'rmdir') && held[a.side] > 0;
      // Held: every deletion the plan has on that side, whether due yet or not; the answer is for exactly these.
      const heldPaths = plan.actions.filter(onHeldSide).map((a) => `${'side' in a ? a.side : ''}\n${a.path}`).sort();
      const key = `${held.local}/${held.remote}/${heldPaths.join('\0')}`;
      const answer = this.approval?.key === key ? this.approval.choice : null;
      this.heldKey = key;
      if (answer === 'restore') {
        // Forget them: next round they are new on the side that still has them and are copied back.
        for (const a of plan.actions) if (onHeldSide(a)) { this.base.delete(a.path); this.dirty = true; }
        actions = actions.filter((a) => !onHeldSide(a));
      } else if (answer === 'delete') {
        actions = [...actions.filter((a) => !onHeldSide(a)), ...plan.actions.filter(onHeldSide)];
      } else {
        actions = actions.filter((a) => !onHeldSide(a));
        heldNow = held;
      }
      if (answer) this.approval = null;
    } else { this.approval = null; this.heldKey = ''; }
    // Kept here as the last full listing: an unchanged folder answers with its token only.
    this.lastRemote = remoteEntries;
    this.remoteToken = remoteScan.token;
    const waiting = actions.filter((a) => (this.trouble.get(a.path)?.until ?? 0) <= now);
    const taken = new Set([...localScan.entries, ...remoteEntries].map((e) => e.path));
    const transfers = waiting.filter((a) => a.kind !== 'record' && a.kind !== 'forget').length;
    const bytesTotal = waiting.reduce((sum, a) => sum + (a.kind === 'copy' ? a.state.size : a.kind === 'conflict' ? a.local.size + a.remote.size : 0), 0);
    const progress = transfers ? { first: baseFiles === 0, done: 0, total: transfers, bytesDone: 0, bytesTotal, startedAt: now } : null;
    this.set({ phase: heldNow ? 'confirm' : transfers ? 'syncing' : this.status.phase === 'confirm' ? 'idle' : this.status.phase, held: heldNow, skipped: plan.skipped,
      remaining: transfers, progress, message: null });
    let changed = false, left = transfers;
    for (const action of waiting) {
      if (this.stopped || this.hooks.pair().paused) break;
      try {
        if (await this.apply(action, taken)) changed = true;
        this.trouble.delete(action.path);
      } catch (error) {
        const e = error instanceof SyncError ? error : new SyncError('sync_failed', String(error));
        if (OFFLINE_CODES.has(e.code)) throw e;
        // A move that did not work: next round copies and deletes instead.
        if (action.kind === 'move') {
          if (e.code === 'method_not_found') this.movesOff = true;
          this.noMove.add(`${action.path}\n${action.to}`);
        } else {
          // Changed meanwhile: the next round decides again. Anything else waits longer each time.
          const attempts = (this.trouble.get(action.path)?.attempts ?? 0) + 1;
          if (e.code !== 'sync_conflict' || attempts > 3) {
            this.trouble.set(action.path, { until: this.now() + Math.min(10 * 60_000, 10_000 * 2 ** (attempts - 1)), attempts, message: e.message });
          } else this.trouble.set(action.path, { until: 0, attempts, message: e.message });
        }
      }
      if (action.kind !== 'record' && action.kind !== 'forget') {
        const p = this.status.progress;
        this.set({ remaining: --left, current: null, progress: p ? { ...p, done: p.done + 1 } : null });
      }
      if (this.dirty && this.now() - this.savedAt > SAVE_EVERY_MS) await this.save();
    }
    if (changed || waiting.length) this.activeAt = this.now();
    const errors = [...this.trouble].filter(([, t]) => t.until > 0).map(([path, t]) => ({ path, message: t.message }));
    const files = [...this.base.values()].filter((b) => !('dir' in b)).length;
    this.set({ phase: heldNow ? 'confirm' : 'idle', current: null, progress: null, remaining: 0, files, errors, lastSyncedAt: errors.length ? this.status.lastSyncedAt : this.now() });
    return changed;
  }

  /** Carries out one action; true when a file or folder changed on either side. */
  private async apply(action: Action, taken: Set<string>): Promise<boolean> {
    const touchesRemote = action.kind === 'compare' || action.kind === 'conflict' || (action.kind === 'copy' ? action.from === 'local' : 'side' in action && action.side === 'remote');
    if (touchesRemote) this.remoteTouched = true;
    const side = (s: Side) => s === 'local' ? this.local : this.remote;
    const record = (path: string, entry: BaseEntry) => { this.base.set(path, entry); this.dirty = true; };
    const forget = (path: string) => { this.base.delete(path); this.dirty = true; };
    switch (action.kind) {
      case 'record': record(action.path, action.entry); return false;
      case 'forget': forget(action.path); return false;
      case 'mkdir': await side(action.side).mkdir(action.path); record(action.path, { dir: true }); return true;
      case 'rmdir': {
        // Kept (something not synced is still in it): marked, so it is neither removed again every round nor brought back.
        const result = await side(action.side).remove(action.path, null, true);
        if (result === 'kept') record(action.path, { dir: true, kept: true }); else forget(action.path);
        return result === 'removed';
      }
      case 'delete': {
        await side(action.side).remove(action.path, action.expect, false);
        forget(action.path);
        this.note({ kind: action.side === 'local' ? 'deleted-here' : 'deleted-there', path: action.path });
        return true;
      }
      case 'move': {
        const moved = await side(action.side).move!(action.path, action.to, action.expect);
        forget(action.path);
        record(action.to, action.side === 'remote' ? { local: action.state, remote: moved } : { local: moved, remote: action.state });
        this.note({ kind: action.side === 'remote' ? 'moved-there' : 'moved-here', path: action.to, from: action.path });
        return true;
      }
      case 'copy': {
        const to = await this.transfer(action.from, action.path, action.path, action.state, action.exec, action.expect);
        record(action.path, action.from === 'local' ? { local: action.state, remote: to } : { local: to, remote: action.state });
        this.note({ kind: action.from === 'local' ? 'up' : 'down', path: action.path });
        return true;
      }
      case 'compare': {
        const [l, r] = await Promise.all([this.local.hash(action.path, action.local), this.remote.hash(action.path, action.remote)]);
        if (l === r) { record(action.path, { local: action.local, remote: action.remote }); return false; }
        return this.conflict(action, taken);
      }
      case 'conflict': return this.conflict(action, taken);
    }
  }

  /** Both kept: the newer keeps the name, the other becomes a conflicted copy beside it, on both sides. */
  private async conflict(action: Extract<Action, { kind: 'compare' | 'conflict' }>, taken: Set<string>): Promise<boolean> {
    const { path, local, remote } = action;
    const isTaken = (p: string) => taken.has(p);
    let copy: string, copyHere: FileState, copyExec: boolean;
    if (local.mtimeMs >= remote.mtimeMs) {
      copy = conflictName(path, this.hooks.pair().computerName, remote.mtimeMs, isTaken);
      taken.add(copy);
      copyHere = await this.transfer('remote', path, copy, remote, action.remoteExec, null);
      copyExec = action.remoteExec;
      const theirs = await this.transfer('local', path, path, local, action.localExec, remote);
      this.base.set(path, { local, remote: theirs });
    } else {
      copy = conflictName(path, this.hooks.hostName(), local.mtimeMs, isTaken);
      taken.add(copy);
      if (!this.local.rename) throw new SyncError('unsupported', '不能改名');
      await this.local.rename(path, copy, local);
      copyHere = local;
      copyExec = action.localExec;
      const mine = await this.transfer('remote', path, path, remote, action.remoteExec, null);
      this.base.set(path, { local: mine, remote });
    }
    this.dirty = true;
    // The copy goes to the other side too, so each computer has both versions.
    const copyThere = await this.transfer('local', copy, copy, copyHere, copyExec, null);
    this.base.set(copy, { local: copyHere, remote: copyThere });
    this.note({ kind: 'conflict', path, copy });
    return true;
  }

  /** Copies a file across in chunks; returns its state on the receiving side. */
  private async transfer(from: Side, fromPath: string, toPath: string, state: FileState, exec: boolean, expect: FileState | null): Promise<FileState> {
    const source = from === 'local' ? this.local : this.remote, target = from === 'local' ? this.remote : this.local;
    const uploadId = randomId();
    const direction = from === 'local' ? 'up' : 'down';
    // From a window someone shared: marked as downloaded on this Mac, never made executable here;
    // going back, the shared copy keeps the permissions it has.
    const guest = this.hooks.pair().guest, fromShare = from === 'remote' && guest;
    const execTo = fromShare ? false : guest ? null : exec;
    // Over the server, every chunk waits its turn under the speed limit (counted as sent, compressed); a direct LAN connection does not.
    const throttled = this.remote.viaServer?.() ?? true;
    // Compressed where the receiving side takes it: the gateway's encodings come from sync.info, this app's own side takes them all.
    const accept = ((from === 'local' ? this.remoteInfo : this.localInfo) ?? NO_INFO).encodings;
    let offset = 0;
    this.set({ current: { path: fromPath, direction, done: 0, total: state.size } });
    for (;;) {
      const length = Math.min(this.hooks.chunkBytes?.() ?? CHUNK_BYTES, state.size - offset);
      const chunk = await source.read(fromPath, offset, Math.max(1, length), state, accept);
      if (chunk.encoding ? !accept.includes(chunk.encoding) : decodedLength(chunk.data) !== length) throw new SyncError('sync_conflict', '文件正在变化');
      if (throttled && length > 0) await this.hooks.throttle?.(decodedLength(chunk.data));
      this.sent += decodedLength(chunk.data);
      const done = offset + length >= state.size;
      const result = await target.write({ path: toPath, uploadId, offset, data: chunk.data, ...(chunk.encoding ? { encoding: chunk.encoding } : {}), done, size: state.size, mtimeMs: state.mtimeMs,
        exec: execTo, expect, ...(fromShare ? { quarantine: true } : {}) });
      offset += length;
      const p = this.status.progress;
      this.set({ current: { path: fromPath, direction, done: offset, total: state.size }, progress: p ? { ...p, bytesDone: p.bytesDone + length } : null });
      if (done) {
        if (!result) throw new SyncError('sync_failed', '没有收到文件状态');
        return result;
      }
    }
  }
}

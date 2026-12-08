import { SyncEngine, type PairStatus, type SavedBase, type SyncPair } from '../engine';
import type { BaseEntry, Entry, FileState } from '../plan';
import { SyncError, type SyncSide, type WriteChunk } from '../sides';

type Stored = { data: Buffer; mtimeMs: number; exec: boolean };

/** A folder in memory that answers as the gateway and the app do: every change checked against `expect`. */
class MemorySide implements SyncSide {
  files = new Map<string, Stored>();
  dirs = new Set<string>();
  trashed: string[] = [];
  parts = new Map<string, Buffer>();
  clock = 1_000;
  offline = false;
  calls: string[] = [];

  put(path: string, text: string, mtimeMs = ++this.clock) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) this.dirs.add(parts.slice(0, i).join('/'));
    this.files.set(path, { data: Buffer.from(text), mtimeMs, exec: false });
  }
  text(path: string) { return this.files.get(path)?.data.toString(); }
  private state(path: string): FileState | null { const f = this.files.get(path); return f ? { size: f.data.length, mtimeMs: f.mtimeMs } : null; }
  private check(path: string, expect: FileState | null) {
    const now = this.state(path);
    if (expect === null ? now !== null : !now || now.size !== expect.size || now.mtimeMs !== expect.mtimeMs) throw new SyncError('sync_conflict', 'changed');
  }
  private online(op: string) { this.calls.push(op); if (this.offline) throw new SyncError('closed', '连接已断开'); }

  root = '/root';
  async scan() {
    this.online('scan');
    const entries: Entry[] = [...this.dirs].map((path) => ({ path, dir: true }));
    for (const [path, f] of this.files) entries.push({ path, size: f.data.length, mtimeMs: f.mtimeMs, ...(f.exec ? { exec: true } : {}) });
    return { entries, truncated: false, root: this.root };
  }
  async read(path: string, offset: number, length: number, expect: FileState) {
    this.online('read');
    this.check(path, expect);
    const f = this.files.get(path)!;
    const data = f.data.subarray(offset, offset + Math.min(length, f.data.length - offset));
    return { data: data.toString('base64'), state: this.state(path)!, done: offset + data.length >= f.data.length };
  }
  writes: WriteChunk[] = [];
  /** Whether this side's files cross the server (the speed limit applies). */
  server = true;
  viaServer() { return this.server; }
  limitBytes: number | null = null;
  limitFails = 0;
  moves = true;
  moveFails = false;
  async info() {
    if (this.limitFails > 0) { this.limitFails--; throw new SyncError('closed', 'offline'); }
    return { maxBytes: this.limitBytes, encodings: [], moves: this.moves };
  }
  async move(from: string, to: string, expect: FileState) {
    this.online('move');
    if (this.moveFails) throw new SyncError('move_unsupported', 'other disk');
    this.check(from, expect);
    if (this.files.has(to)) throw new SyncError('sync_conflict', 'taken');
    const parts = to.split('/');
    for (let i = 1; i < parts.length; i++) this.dirs.add(parts.slice(0, i).join('/'));
    this.files.set(to, this.files.get(from)!);
    this.files.delete(from);
    return this.state(to)!;
  }
  async write(c: WriteChunk) {
    this.online('write');
    this.writes.push(c);
    const part = Buffer.concat([c.offset ? this.parts.get(c.uploadId)! : Buffer.alloc(0), Buffer.from(c.data, 'base64')]);
    this.parts.set(c.uploadId, part);
    if (!c.done) return null;
    this.parts.delete(c.uploadId);
    this.check(c.path, c.expect);
    const parts = c.path.split('/');
    for (let i = 1; i < parts.length; i++) this.dirs.add(parts.slice(0, i).join('/'));
    this.files.set(c.path, { data: part, mtimeMs: c.mtimeMs, exec: c.exec ?? this.files.get(c.path)?.exec ?? false });
    return this.state(c.path)!;
  }
  async remove(path: string, expect: FileState | null, dir: boolean) {
    this.online('remove');
    if (dir) {
      if (!this.dirs.has(path)) return 'gone' as const;
      if ([...this.files.keys(), ...this.dirs].some((p) => p.startsWith(`${path}/`))) return 'kept' as const;
      this.dirs.delete(path);
      return 'removed' as const;
    }
    if (!this.files.has(path)) return 'gone' as const;
    this.check(path, expect);
    this.files.delete(path);
    this.trashed.push(path);
    return 'removed' as const;
  }
  async mkdir(path: string) { this.online('mkdir'); const parts = path.split('/'); for (let i = 1; i <= parts.length; i++) this.dirs.add(parts.slice(0, i).join('/')); }
  async hash(path: string, expect: FileState) { this.online('hash'); this.check(path, expect); return this.files.get(path)!.data.toString('base64'); }
  async rename(from: string, to: string, expect: FileState) {
    this.online('rename');
    this.check(from, expect);
    if (this.files.has(to)) throw new SyncError('sync_conflict', 'taken');
    this.files.set(to, this.files.get(from)!);
    this.files.delete(from);
  }
}

const pair = (patch: Partial<SyncPair> = {}): SyncPair => ({ id: 'p1', computerId: 'c1', computerName: 'MacBook Pro', guest: false, remoteRoot: '/Users/me/paper',
  remoteLabel: 'paper', localId: 'l1', localPath: '/Users/you/Panecast 同步/paper', exclude: ['.DS_Store', 'node_modules'], maxBytes: 20 * 1024 * 1024,
  paused: false, createdAt: 0, ...patch });

function setup(patch: Partial<SyncPair> = {}, options: { confirmDeletionsMs?: number; throttle?: (bytes: number) => Promise<void>; chunkBytes?: () => number } = {}) {
  const local = new MemorySide(), remote = new MemorySide();
  remote.clock = 50_000;
  let saved: SavedBase = { entries: new Map<string, BaseEntry>(), roots: {} };
  const statuses: PairStatus[] = [];
  let config = pair(patch);
  const clock = { now: new Date(2026, 11, 8, 14, 30).getTime() };
  const engine = new SyncEngine(local, remote, {
    pair: () => config,
    loadBase: async () => ({ entries: new Map(saved.entries), roots: { ...saved.roots } }),
    saveBase: async (next) => { saved = { entries: new Map(next.entries), roots: { ...next.roots } }; },
    hostName: () => 'MacBook Air',
    onStatus: (status) => statuses.push(status),
    now: () => clock.now,
    confirmDeletionsMs: options.confirmDeletionsMs ?? 0,
    throttle: options.throttle,
    chunkBytes: options.chunkBytes,
  });
  const round = async () => engine.round();
  return { local, remote, engine, round, statuses, clock, last: () => statuses.at(-1)!, setPair: (p: Partial<SyncPair>) => { config = { ...config, ...p }; } };
}

describe('folder sync engine', () => {
  it('merges both folders on the first round, then has nothing to do', async () => {
    const { local, remote, round, last } = setup();
    local.put('notes/a.md', 'from mac');
    remote.put('paper/main.tex', 'from the other computer');
    remote.put('node_modules/x.js', 'never');
    expect(await round()).toBe(true);
    expect(remote.text('notes/a.md')).toBe('from mac');
    expect(local.text('paper/main.tex')).toBe('from the other computer');
    expect(local.files.has('node_modules/x.js')).toBe(false);
    // Copies keep the modification time they had.
    expect(local.files.get('paper/main.tex')!.mtimeMs).toBe(remote.files.get('paper/main.tex')!.mtimeMs);
    expect(last()).toMatchObject({ phase: 'idle', files: 2, remaining: 0 });
    remote.calls = []; local.calls = [];
    expect(await round()).toBe(false);
    expect(remote.calls).toEqual(['scan']);
  });

  it('carries edits and deletions over in both directions', async () => {
    const { local, remote, round, last } = setup();
    local.put('a.md', 'one'); local.put('b.md', 'two');
    await round();
    local.put('a.md', 'one, edited');
    remote.put('b.md', 'two, edited there');
    await round();
    expect(remote.text('a.md')).toBe('one, edited');
    expect(local.text('b.md')).toBe('two, edited there');
    local.files.delete('a.md');
    await round();
    expect(remote.files.has('a.md')).toBe(false);
    expect(remote.trashed).toEqual(['a.md']);
    expect(last().recent.map((r) => [r.kind, r.path])).toEqual([['deleted-there', 'a.md'], ['down', 'b.md'], ['up', 'a.md'], ['up', 'b.md'], ['up', 'a.md']]);
  });

  it('keeps both versions of a file edited on both sides', async () => {
    const { local, remote, round } = setup();
    local.put('report.md', 'base');
    await round();
    remote.put('report.md', 'their longer edit', 90_000);
    local.put('report.md', 'my edit', 95_000);
    await round();
    // Mine is newer: it keeps the name everywhere; theirs is kept beside it as a conflicted copy, on both sides.
    expect(remote.text('report.md')).toBe('my edit');
    expect(local.text('report.md')).toBe('my edit');
    const [name] = [...local.files.keys()].filter((p) => p.includes('冲突副本 MacBook Pro'));
    expect(name).toMatch(/^report（冲突副本 MacBook Pro \d\d-\d\d \d\d\.\d\d）\.md$/);
    expect(local.text(name)).toBe('their longer edit');
    expect(remote.text(name)).toBe('their longer edit');
    expect(await round()).toBe(false);
  });

  it('names this Mac on its own copy when the other side\'s edit is newer', async () => {
    const { local, remote, round } = setup();
    local.put('a.md', 'base');
    await round();
    local.put('a.md', 'older local edit', 90_000);
    remote.put('a.md', 'newer edit there', 95_000);
    await round();
    const [name] = [...remote.files.keys()].filter((p) => p.includes('冲突副本 MacBook Air'));
    expect(remote.text(name)).toBe('older local edit');
    expect(local.text(name)).toBe('older local edit');
    expect(local.text('a.md')).toBe('newer edit there');
    expect(await round()).toBe(false);
  });

  it('records files that are already the same on both sides without copying them', async () => {
    const { local, remote, round } = setup();
    local.put('same.md', 'identical', 10);
    remote.put('same.md', 'identical', 20);
    expect(await round()).toBe(false);
    expect(remote.calls).not.toContain('write');
    expect(local.calls).not.toContain('write');
  });

  it('moves a large file in 1 MiB chunks and shows progress', async () => {
    const { local, remote, round, statuses } = setup();
    local.put('data.bin', 'x'.repeat(2.5 * 1024 * 1024));
    await round();
    expect(remote.files.get('data.bin')!.data.length).toBe(2.5 * 1024 * 1024);
    expect(local.calls.filter((c) => c === 'read')).toHaveLength(3);
    const steps = statuses.map((s) => s.current?.done).filter(Boolean);
    expect([...new Set(steps)]).toEqual([1024 * 1024, 2 * 1024 * 1024, 2.5 * 1024 * 1024]);
    // The round's progress: one item, its bytes counted chunk by chunk, marked as the first sync.
    const progress = statuses.map((s) => s.progress).filter(Boolean);
    expect(progress[0]).toMatchObject({ first: true, done: 0, total: 1, bytesDone: 0, bytesTotal: 2.5 * 1024 * 1024 });
    expect(progress.at(-1)).toMatchObject({ done: 1, bytesDone: 2.5 * 1024 * 1024 });
    expect(statuses.at(-1)!.progress).toBeNull();
  });

  it('never overwrites a file that changed after the round looked at it', async () => {
    const { local, remote, round } = setup();
    local.put('a.md', 'v1');
    await round();
    local.put('a.md', 'v2 from mac');
    const original = remote.scan.bind(remote);
    // The other computer edits the file right after it was listed.
    remote.scan = async () => { const listed = await original(); remote.put('a.md', 'edited there meanwhile'); return listed; };
    await round();
    expect(remote.text('a.md')).toBe('edited there meanwhile');
    remote.scan = original;
    await round();
    // Both edited: both are kept.
    expect([...remote.files.values()].map((f) => f.data.toString()).sort()).toEqual(['edited there meanwhile', 'v2 from mac']);
  });

  it('asks before deleting many files, and can bring them back instead', async () => {
    const { local, remote, round, engine, last } = setup();
    for (let i = 0; i < 30; i++) local.put(`f${i}.md`, `file ${i}`);
    await round();
    for (let i = 0; i < 25; i++) local.files.delete(`f${i}.md`);
    await round();
    expect(last()).toMatchObject({ phase: 'confirm', held: { local: 0, remote: 25 } });
    expect(remote.files.size).toBe(30);
    engine.resolveHeld('restore');
    await round();
    await round();
    expect(local.files.size).toBe(30);
    expect(last()).toMatchObject({ phase: 'idle', held: null });
  });

  it('treats an emptied folder as a question, never as 30 deletions', async () => {
    const { local, remote, round, engine, last } = setup();
    local.put('a.md', 'a'); local.put('b.md', 'b');
    await round();
    remote.files.clear();
    await round();
    expect(last()).toMatchObject({ phase: 'confirm', held: { local: 2, remote: 0 } });
    expect(local.files.size).toBe(2);
    engine.resolveHeld('delete');
    await round();
    expect(local.files.size).toBe(0);
    expect(local.trashed.sort()).toEqual(['a.md', 'b.md']);
  });

  it('stops a round when the connection drops', async () => {
    const { local, remote, round } = setup();
    local.put('a.md', 'a');
    remote.offline = true;
    await expect(round()).rejects.toMatchObject({ code: 'closed' });
    remote.offline = false;
    await round();
    expect(remote.text('a.md')).toBe('a');
  });

  it('runs rounds until stopped and reports being offline', async () => {
    const { local, remote, engine, statuses } = setup();
    local.put('a.md', 'a');
    remote.offline = true;
    engine.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(statuses.some((s) => s.phase === 'offline')).toBe(true);
    remote.offline = false;
    engine.poke();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await engine.stop();
    expect(remote.text('a.md')).toBe('a');
  });

  it('deletes on the other side only when a file is still gone a moment later', async () => {
    const { local, remote, round, clock } = setup({}, { confirmDeletionsMs: 2000 });
    local.put('a.md', 'a'); local.put('b.md', 'b');
    await round();
    // An editor saving by delete-then-write: gone for one look, back the next.
    const saved = local.files.get('a.md')!;
    local.files.delete('a.md');
    await round();
    expect(remote.files.has('a.md')).toBe(true);
    local.files.set('a.md', saved);
    clock.now += 2500;
    await round();
    expect(remote.files.has('a.md')).toBe(true);
    // Really deleted: gone in two looks 2 s apart.
    local.files.delete('b.md');
    await round();
    expect(remote.files.has('b.md')).toBe(true);
    clock.now += 2500;
    await round();
    expect(remote.files.has('b.md')).toBe(false);
  });

  it('carries out only the deletions the person was shown', async () => {
    const { local, remote, round, engine, last } = setup();
    for (let i = 0; i < 60; i++) local.put(`f${i}.md`, `file ${i}`);
    await round();
    for (let i = 0; i < 25; i++) local.files.delete(`f${i}.md`);
    await round();
    expect(last().held).toEqual({ local: 0, remote: 25 });
    // More went before the answer arrived: asked again, nothing deleted.
    for (let i = 25; i < 40; i++) local.files.delete(`f${i}.md`);
    engine.resolveHeld('delete');
    await round();
    expect(last()).toMatchObject({ phase: 'confirm', held: { local: 0, remote: 40 } });
    expect(remote.files.size).toBe(60);
    engine.resolveHeld('delete');
    await round();
    expect(remote.files.size).toBe(20);
  });

  it('leaves alone what sits under a link, and never deletes it elsewhere', async () => {
    const { local, remote, round, last } = setup();
    local.put('docs/a.md', 'a');
    await round();
    // The folder became a link on this Mac: the other side keeps its files.
    const original = local.scan.bind(local);
    local.scan = async () => ({ entries: [{ path: 'docs', link: true }], truncated: false, root: local.root });
    await round();
    expect(remote.files.has('docs/a.md')).toBe(true);
    expect(last().skipped).toEqual([{ path: 'docs', reason: 'link' }]);
    local.scan = original;
  });

  it('keeps a shared window\'s hidden files out, and marks what comes from it', async () => {
    const { local, remote, round } = setup({ guest: true, remoteRoot: null });
    local.put('.env', 'SECRET=1');
    local.put('notes.md', 'mine');
    remote.put('run.sh', '#!/bin/sh');
    remote.files.get('run.sh')!.exec = true;
    await round();
    expect(remote.files.has('.env')).toBe(false);
    expect(remote.text('notes.md')).toBe('mine');
    const download = local.writes.find((w) => w.path === 'run.sh')!;
    expect(download).toMatchObject({ exec: false, quarantine: true });
    expect(remote.writes.every((w) => !w.quarantine)).toBe(true);
  });

  it('stops when a folder is now another folder', async () => {
    const { local, remote, round } = setup();
    local.put('a.md', 'a');
    await round();
    remote.root = '/somewhere/else';
    await expect(round()).rejects.toMatchObject({ code: 'root_moved' });
  });

  it('never sends a file larger than the other side takes', async () => {
    const { local, remote, round, last } = setup({ guest: true, remoteRoot: null, maxBytes: 100 * 1024 * 1024 });
    remote.limitBytes = 50 * 1024 * 1024;
    local.put('big.bin', 'x'.repeat(60 * 1024 * 1024));
    await round();
    expect(remote.files.has('big.bin')).toBe(false);
    expect(last().skipped).toEqual([{ path: 'big.bin', reason: 'too_large', size: 60 * 1024 * 1024 }]);
  });

  it('asks the other side\'s size limit again when it could not answer', async () => {
    const { local, remote, round, last } = setup({ guest: true, remoteRoot: null, maxBytes: 100 * 1024 * 1024 });
    remote.limitBytes = 50 * 1024 * 1024;
    remote.limitFails = 1;
    local.put('small.md', 'x');
    await round();
    local.put('big.bin', 'x'.repeat(60 * 1024 * 1024));
    await round();
    expect(remote.files.has('big.bin')).toBe(false);
    expect(last().skipped.map((s) => s.path)).toEqual(['big.bin']);
  });

  it('keeps a shared script executable after a guest edits it', async () => {
    const { local, remote, round } = setup({ guest: true, remoteRoot: null });
    remote.put('run.sh', '#!/bin/sh\necho 1');
    remote.files.get('run.sh')!.exec = true;
    await round();
    expect(local.files.get('run.sh')!.exec).toBe(false);
    local.put('run.sh', '#!/bin/sh\necho 2', 99_000);
    await round();
    expect(remote.text('run.sh')).toBe('#!/bin/sh\necho 2');
    expect(remote.files.get('run.sh')!.exec).toBe(true);
    expect(remote.writes.at(-1)!.exec).toBeNull();
  });

  it('leaves a folder deleted here alone while the other side keeps something unsynced in it', async () => {
    const { local, remote, round } = setup();
    local.put('app/index.js', 'x');
    await round();
    remote.put('app/node_modules/x.js', 'never synced');
    local.files.delete('app/index.js'); local.dirs.delete('app');
    await round(); await round(); await round();
    expect(local.dirs.has('app')).toBe(false);
    expect(remote.dirs.has('app')).toBe(true);
    expect(remote.calls.filter((c) => c === 'remove').length).toBe(2);
  });

  it('waits its turn under the speed limit for every chunk that crosses the server', async () => {
    const asked: number[] = [];
    const { local, remote, round } = setup({}, { throttle: async (bytes) => { asked.push(bytes); }, chunkBytes: () => 512 * 1024 });
    local.put('a.bin', 'x'.repeat(1200 * 1024));
    remote.put('b.md', 'small');
    await round();
    expect(asked.sort((a, b) => a - b)).toEqual([5, 176 * 1024, 512 * 1024, 512 * 1024]);
    // Over a direct LAN connection nothing waits.
    asked.length = 0;
    remote.server = false;
    local.put('c.bin', 'y'.repeat(700 * 1024));
    await round();
    expect(asked).toEqual([]);
    expect(remote.files.get('c.bin')!.data.length).toBe(700 * 1024);
  });

  it('moves a renamed file on the other side instead of sending it again', async () => {
    const { local, remote, round, clock } = setup({}, { confirmDeletionsMs: 2000 });
    local.put('drafts/report.md', 'x'.repeat(5000));
    await round();
    remote.calls = [];
    // Renamed and moved on this Mac: same size and time, new place.
    local.files.set('final/报告.md', local.files.get('drafts/report.md')!);
    local.dirs.add('final');
    local.files.delete('drafts/report.md');
    await round();
    // Waits as a deletion does, and sends nothing meanwhile.
    expect(remote.files.has('drafts/report.md')).toBe(true);
    expect(remote.calls).not.toContain('write');
    clock.now += 2500;
    await round();
    expect(remote.files.has('drafts/report.md')).toBe(false);
    expect(remote.text('final/报告.md')).toBe('x'.repeat(5000));
    expect(remote.calls).toContain('move');
    expect(remote.calls).not.toContain('write');
  });

  it('copies and deletes instead when the other side cannot move the file', async () => {
    const { local, remote, round } = setup();
    local.put('a.md', 'aaaa');
    await round();
    remote.moveFails = true;
    local.files.set('b.md', local.files.get('a.md')!);
    local.files.delete('a.md');
    await round();
    await round();
    expect(remote.text('b.md')).toBe('aaaa');
    expect(remote.files.has('a.md')).toBe(false);
  });

  it('asks the other computer less often once both sides have been quiet a while', async () => {
    const { local, remote, round, clock } = setup();
    local.put('a.md', 'a');
    await round();
    // The next look sees the copy there; from then on nothing changes.
    clock.now += 4000;
    await round();
    clock.now += 3 * 60_000;
    await round();
    remote.calls = [];
    // Quiet: rounds 4 s apart do not ask the other side.
    for (let i = 0; i < 5; i++) { clock.now += 4000; await round(); }
    expect(remote.calls.filter((c) => c === 'scan')).toHaveLength(0);
    clock.now += 30_000;
    await round();
    expect(remote.calls.filter((c) => c === 'scan')).toHaveLength(1);
    // A change here is taken up at once, and the pace is back to every round.
    local.put('b.md', 'b');
    clock.now += 4000;
    await round();
    expect(remote.text('b.md')).toBe('b');
    remote.calls = [];
    clock.now += 4000;
    await round();
    expect(remote.calls.filter((c) => c === 'scan')).toHaveLength(1);
  });
});

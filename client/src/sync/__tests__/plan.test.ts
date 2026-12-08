import { conflictName, heldDeletions, nameMatcher, planSync, type BaseEntry, type Entry } from '../plan';

const f = (path: string, size: number, mtimeMs: number, extra: Partial<Entry> = {}): Entry => ({ path, size, mtimeMs, ...extra });
const d = (path: string): Entry => ({ path, dir: true });
const synced = (size: number, mtimeMs: number, remote = { size, mtimeMs: mtimeMs + 7 }): BaseEntry => ({ local: { size, mtimeMs }, remote });
const plan = (local: Entry[], remote: Entry[], base: [string, BaseEntry][] = [], options: { exclude?: string[]; maxBytes?: number; moves?: boolean } = {}) =>
  planSync({ local, remote, base: new Map(base), ...options });

describe('folder sync plan', () => {
  it('copies new files and folders both ways on the first sync, and deletes nothing', () => {
    const result = plan([d('docs'), f('docs/a.md', 3, 10)], [f('b.md', 4, 20), d('img')]);
    expect(result.actions).toEqual([
      { kind: 'mkdir', side: 'remote', path: 'docs' },
      { kind: 'mkdir', side: 'local', path: 'img' },
      { kind: 'copy', from: 'remote', path: 'b.md', state: { size: 4, mtimeMs: 20 }, exec: false, expect: null },
      { kind: 'copy', from: 'local', path: 'docs/a.md', state: { size: 3, mtimeMs: 10 }, exec: false, expect: null },
    ]);
    expect(result.deletions).toEqual({ local: 0, remote: 0 });
  });

  it('copies a file edited on one side over the unchanged other', () => {
    const base: [string, BaseEntry][] = [['a.md', synced(3, 10)]];
    expect(plan([f('a.md', 5, 99)], [f('a.md', 3, 17)], base).actions).toEqual([
      { kind: 'copy', from: 'local', path: 'a.md', state: { size: 5, mtimeMs: 99 }, exec: false, expect: { size: 3, mtimeMs: 17 } },
    ]);
    expect(plan([f('a.md', 3, 10)], [f('a.md', 8, 50, { exec: true })], base).actions).toEqual([
      { kind: 'copy', from: 'remote', path: 'a.md', state: { size: 8, mtimeMs: 50 }, exec: true, expect: { size: 3, mtimeMs: 10 } },
    ]);
    expect(plan([f('a.md', 3, 10)], [f('a.md', 3, 17)], base).actions).toEqual([]);
  });

  it('deletes on the other side what one side deleted, only if it is unchanged there', () => {
    const base: [string, BaseEntry][] = [['a.md', synced(3, 10)], ['b.md', synced(4, 20)]];
    const result = plan([f('b.md', 4, 20)], [f('a.md', 3, 17)], base);
    expect(result.actions).toEqual([
      { kind: 'delete', side: 'remote', path: 'a.md', expect: { size: 3, mtimeMs: 17 } },
      { kind: 'delete', side: 'local', path: 'b.md', expect: { size: 4, mtimeMs: 20 } },
    ]);
    expect(result.deletions).toEqual({ local: 1, remote: 1 });
    // Edited on the other side meanwhile: the edit comes back instead.
    expect(plan([], [f('a.md', 9, 99)], [['a.md', synced(3, 10)]]).actions).toEqual([
      { kind: 'copy', from: 'remote', path: 'a.md', state: { size: 9, mtimeMs: 99 }, exec: false, expect: null },
    ]);
    expect(plan([], [], [['a.md', synced(3, 10)]]).actions).toEqual([{ kind: 'forget', path: 'a.md' }]);
  });

  it('compares files edited on both sides, and keeps both when they differ', () => {
    const base: [string, BaseEntry][] = [['a.md', synced(3, 10)]];
    expect(plan([f('a.md', 5, 30)], [f('a.md', 5, 40)], base).actions).toEqual([
      { kind: 'compare', path: 'a.md', local: { size: 5, mtimeMs: 30 }, remote: { size: 5, mtimeMs: 40 }, localExec: false, remoteExec: false },
    ]);
    expect(plan([f('a.md', 5, 30)], [f('a.md', 6, 40)], base).actions[0]).toMatchObject({ kind: 'conflict', path: 'a.md' });
    // Present on both sides before any sync: compared, not overwritten.
    expect(plan([f('n.md', 2, 1)], [f('n.md', 3, 2)]).actions[0]).toMatchObject({ kind: 'conflict' });
  });

  it('removes a folder deleted on one side after its files, deepest first', () => {
    const base: [string, BaseEntry][] = [['a', { dir: true }], ['a/b', { dir: true }], ['a/b/x.md', synced(1, 1)]];
    const result = plan([], [d('a'), d('a/b'), f('a/b/x.md', 1, 8)], base);
    expect(result.actions).toEqual([
      { kind: 'delete', side: 'remote', path: 'a/b/x.md', expect: { size: 1, mtimeMs: 8 } },
      { kind: 'rmdir', side: 'remote', path: 'a/b' },
      { kind: 'rmdir', side: 'remote', path: 'a' },
    ]);
  });

  it('leaves out excluded names at any depth and forgets what they once synced', () => {
    const result = plan([d('app'), d('app/node_modules'), f('app/node_modules/x.js', 1, 1), f('a.tmp', 1, 1), f('app/index.js', 2, 2)], [],
      [['app/node_modules/x.js', synced(1, 1)]], { exclude: ['node_modules', '*.tmp'] });
    expect(result.actions.map((a) => [a.kind, a.path])).toEqual([['mkdir', 'app'], ['copy', 'app/index.js'], ['forget', 'app/node_modules/x.js']]);
  });

  it('skips large files, hard-linked ones and names that differ only in case, without deleting them', () => {
    const result = plan([f('big.mov', 30 * 1024 * 1024, 1), f('Readme.md', 1, 1)], [f('big.mov', 1, 1), f('README.md', 1, 1), f('shared', 1, 1, { linked: true })],
      [['big.mov', synced(1, 1)]], { maxBytes: 20 * 1024 * 1024 });
    expect(result.actions).toEqual([]);
    expect(result.skipped).toEqual([
      { path: 'README.md', reason: 'case' }, { path: 'Readme.md', reason: 'case' },
      { path: 'big.mov', reason: 'too_large', size: 30 * 1024 * 1024 }, { path: 'shared', reason: 'linked' },
    ]);
  });

  it('leaves a path alone where one side has a folder and the other a file', () => {
    const result = plan([d('x'), f('x/a', 1, 1)], [f('x', 1, 1)]);
    expect(result.actions).toEqual([]);
    expect(result.skipped).toEqual([{ path: 'x', reason: 'kind' }]);
  });

  it('holds many deletions at once for the person to confirm', () => {
    const base = new Map<string, BaseEntry>(Array.from({ length: 40 }, (_, i) => [`f${i}`, synced(1, 1)]));
    const remote = Array.from({ length: 40 }, (_, i) => f(`f${i}`, 1, 8));
    const emptied = planSync({ local: [], remote, base });
    expect(heldDeletions(emptied, 40)).toEqual({ local: 0, remote: 40 });
    const few = planSync({ local: remote.slice(3).map((e) => ({ ...e, mtimeMs: 1 })), remote, base });
    expect(heldDeletions(few, 40)).toEqual({ local: 0, remote: 0 });
  });

  it('names a conflicted copy after its computer and time, past names in use', () => {
    const at = new Date(2026, 11, 8, 14, 30).getTime();
    expect(conflictName('docs/报告.docx', 'MacBook Air', at, () => false)).toBe('docs/报告（冲突副本 MacBook Air 12-08 14.30）.docx');
    const taken = new Set(['Makefile（冲突副本 Mac 12-08 14.30）']);
    expect(conflictName('Makefile', 'Mac', at, (p) => taken.has(p))).toBe('Makefile（冲突副本 Mac 12-08 14.30 2）');
  });

  it('matches names with * and ? only', () => {
    const excluded = nameMatcher(['*.log', '~$*', 'a?c', 'x/y']);
    expect([excluded('app.log'), excluded('~$a.docx'), excluded('abc'), excluded('x/y'), excluded('a.logx')]).toEqual([true, true, true, false, false]);
  });

  it('leaves folders named alike in another Unicode form alone, with what is under them', () => {
    const nfc = 'caf\u00e9', nfd = 'cafe\u0301';
    const result = plan([d(nfd), f(`${nfd}/b.md`, 1, 1)], [d(nfc), f(`${nfc}/b.md`, 1, 8)], [[nfc, { dir: true }], [`${nfc}/b.md`, synced(1, 1)]]);
    expect(result.actions).toEqual([]);
    expect(result.skipped.map((s) => s.reason)).toEqual(['case', 'case']);
  });

  it('pairs a file that left one path with a new one of the same size and time as a move', () => {
    const base: [string, BaseEntry][] = [['a/x.md', synced(10, 100)], ['a/y.md', synced(20, 200)]];
    // x.md renamed here; y.md deleted here; a new file of another size appeared.
    const result = plan([f('b/x2.md', 10, 100), f('new.md', 5, 5)], [f('a/x.md', 10, 107), f('a/y.md', 20, 207)], base, { moves: true });
    expect(result.actions).toContainEqual({ kind: 'move', side: 'remote', path: 'a/x.md', to: 'b/x2.md', expect: { size: 10, mtimeMs: 107 }, state: { size: 10, mtimeMs: 100 }, exec: false });
    expect(result.actions).toContainEqual({ kind: 'delete', side: 'remote', path: 'a/y.md', expect: { size: 20, mtimeMs: 207 } });
    expect(result.actions.filter((a) => a.kind === 'copy').map((a) => a.path)).toEqual(['new.md']);
    expect(result.deletions).toEqual({ local: 0, remote: 1 });
  });

  it('copies instead when the pairing is ambiguous or the move failed before', () => {
    const base: [string, BaseEntry][] = [['a.md', synced(10, 100)], ['b.md', synced(10, 100)]];
    const ambiguous = plan([f('c.md', 10, 100), f('d.md', 10, 100)], [f('a.md', 10, 107), f('b.md', 10, 107)], base, { moves: true });
    expect(ambiguous.actions.some((a) => a.kind === 'move')).toBe(false);
    const failed = planSync({ local: [f('c.md', 10, 100)], remote: [f('a.md', 10, 107)], base: new Map([['a.md', synced(10, 100)]]), moves: true, noMove: () => true });
    expect(failed.actions.map((a) => a.kind).sort()).toEqual(['copy', 'delete']);
  });
});

/**
 * Folder sync's decisions, made from three listings: this Mac's folder
 * (`local`), the other computer's (`remote`) and what both held after the
 * last sync (`base`). A side changed a file when it differs from the base;
 * a file changed on one side only is copied over or, if deleted there,
 * deleted on the other. Changed on both sides: equal contents are fine,
 * different ones are a conflict and both are kept. With no base (the first
 * sync, or a new file) nothing is ever deleted.
 *
 * Every copy and deletion carries what the receiving side should still hold
 * (`expect`): the side refuses if the file changed in between, and the next
 * round decides again.
 */
export type FileState = { size: number; mtimeMs: number };
/** `link`: a symbolic link, never followed; `linked`: a file with other hard links (a guest's gateway leaves it alone). */
export type Entry = { path: string; dir?: boolean; size?: number; mtimeMs?: number; exec?: boolean; linked?: boolean; link?: boolean };
/** What both sides held after the last sync: a folder, or a file's state on each side. */
/** `kept`: deleted on one side while the other still held something not synced; left as it is. */
export type BaseEntry = { dir: true; kept?: true } | { local: FileState; remote: FileState };
export type Side = 'local' | 'remote';

export type Action =
  | { kind: 'mkdir'; side: Side; path: string }
  /** Copies `from`'s file to the other side; `expect`: what the other side holds now (null: nothing). */
  | { kind: 'copy'; from: Side; path: string; state: FileState; exec: boolean; expect: FileState | null }
  | { kind: 'delete'; side: Side; path: string; expect: FileState }
  /** Renamed or moved on the other side (same size and time, old path gone): moved on `side` from `path` to `to`; `state`: the other side's. */
  | { kind: 'move'; side: Side; path: string; to: string; expect: FileState; state: FileState; exec: boolean }
  | { kind: 'rmdir'; side: Side; path: string }
  /** Both sides hold a file of the same size: equal contents are recorded, different ones are a conflict. */
  | { kind: 'compare'; path: string; local: FileState; remote: FileState; localExec: boolean; remoteExec: boolean }
  | { kind: 'conflict'; path: string; local: FileState; remote: FileState; localExec: boolean; remoteExec: boolean }
  | { kind: 'record'; path: string; entry: BaseEntry }
  | { kind: 'forget'; path: string };

export type Skipped = { path: string; reason: 'too_large' | 'linked' | 'case' | 'kind' | 'link'; size?: number };
export type Plan = { actions: Action[]; skipped: Skipped[]; deletions: Record<Side, number> };

export const DEFAULT_EXCLUDE = ['.git', '.DS_Store', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.cache', 'build', 'dist', 'target',
  '*.tmp', '~$*', '.~lock.*', 'Thumbs.db', 'Icon\r'];
export const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

const other = (side: Side): Side => side === 'local' ? 'remote' : 'local';
const same = (a: FileState, b: FileState) => a.size === b.size && a.mtimeMs === b.mtimeMs;
const stateOf = (entry: Entry): FileState => ({ size: entry.size ?? 0, mtimeMs: entry.mtimeMs ?? 0 });
const depth = (path: string) => path.split('/').length;

/** `*` and `?` in names, as the gateway and this Mac's side match them. */
export function nameMatcher(patterns: readonly string[]): (name: string) => boolean {
  const expressions = patterns.filter((p) => p && !p.includes('/')).map((pattern) =>
    new RegExp(`^${[...pattern].map((c) => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('')}$`, 'u'));
  return (name) => expressions.some((expression) => expression.test(name));
}

/**
 * `moves`: pair a deleted file with a new one of the same size and time on
 * the same side, and move it on the other side instead of copying it again;
 * `noMove` names pairs whose move failed (copied and deleted instead).
 */
export function planSync(input: {
  local: readonly Entry[]; remote: readonly Entry[]; base: ReadonlyMap<string, BaseEntry>;
  exclude?: readonly string[]; maxBytes?: number; moves?: boolean; noMove?: (from: string, to: string) => boolean;
}): Plan {
  const excluded = nameMatcher(input.exclude ?? DEFAULT_EXCLUDE);
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES;
  const local = new Map(input.local.map((e) => [e.path, e]));
  const remote = new Map(input.remote.map((e) => [e.path, e]));
  const actions: Action[] = [];
  const skipped: Skipped[] = [];
  const paths = new Set([...local.keys(), ...remote.keys(), ...input.base.keys()]);
  // Names differing only in case or Unicode form are one file on a Mac: leave such paths, and what is under them, alone.
  const twinKey = (path: string) => path.normalize('NFC').toLowerCase();
  const byCase = new Map<string, string[]>();
  for (const path of paths) { const key = twinKey(path); byCase.set(key, [...(byCase.get(key) ?? []), path]); }
  const blockedFolders: string[] = [];
  for (const path of [...paths].sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))) {
    const l = local.get(path), r = remote.get(path), b = input.base.get(path);
    if (path.split('/').some(excluded)) { if (b) actions.push({ kind: 'forget', path }); continue; }
    if (blockedFolders.some((folder) => path.startsWith(`${folder}/`))) continue;
    if ((byCase.get(twinKey(path))?.length ?? 0) > 1) { if (l || r) skipped.push({ path, reason: 'case' }); blockedFolders.push(path); continue; }
    const tooBig = [l, r].find((e) => e && !e.dir && (e.size ?? 0) > maxBytes);
    if (tooBig) { skipped.push({ path, reason: 'too_large', size: tooBig.size }); continue; }
    // A link (or a folder that became one) is left alone with all that was synced under it: never taken for deleted files.
    if (l?.link || r?.link) { skipped.push({ path, reason: 'link' }); blockedFolders.push(path); continue; }
    if (l?.linked || r?.linked) { skipped.push({ path, reason: 'linked' }); continue; }
    if (l && r && Boolean(l.dir) !== Boolean(r.dir)) { skipped.push({ path, reason: 'kind' }); blockedFolders.push(path); continue; }

    if (l?.dir || r?.dir || (b && 'dir' in b && !l && !r)) {
      folder(path, l, r, b, actions);
      continue;
    }
    file(path, l, r, b && !('dir' in b) ? b : undefined, actions);
  }
  if (input.moves) pairMoves(actions, input.base, input.noMove);
  const order = (a: Action) => a.kind === 'mkdir' ? 0 : a.kind === 'delete' ? 2 : a.kind === 'rmdir' ? 3 : a.kind === 'record' || a.kind === 'forget' ? 4 : 1;
  actions.sort((a, b) => order(a) - order(b) || (a.kind === 'rmdir' && b.kind === 'rmdir' ? depth(b.path) - depth(a.path) : 0));
  const deletions = { local: 0, remote: 0 };
  for (const action of actions) if (action.kind === 'delete') deletions[action.side]++;
  return { actions, skipped, deletions };
}

/** A file that left one path and a new file at another, on the same side, with the same size and time: a rename or a move. Only unambiguous pairs. */
function pairMoves(actions: Action[], base: ReadonlyMap<string, BaseEntry>, noMove?: (from: string, to: string) => boolean) {
  const key = (side: Side, state: FileState) => `${side}|${state.size}|${state.mtimeMs}`;
  const gone = new Map<string, Extract<Action, { kind: 'delete' }>[]>(), fresh = new Map<string, Extract<Action, { kind: 'copy' }>[]>();
  for (const a of actions) {
    if (a.kind === 'delete') {
      const b = base.get(a.path);
      if (!b || 'dir' in b) continue;
      const moved = other(a.side);
      const k = key(moved, b[moved]);
      gone.set(k, [...(gone.get(k) ?? []), a]);
    } else if (a.kind === 'copy' && a.expect === null) {
      const k = key(a.from, a.state);
      fresh.set(k, [...(fresh.get(k) ?? []), a]);
    }
  }
  for (const [k, deletes] of gone) {
    const copies = fresh.get(k);
    if (deletes.length !== 1 || copies?.length !== 1) continue;
    const [d] = deletes, [c] = copies;
    if (noMove?.(d.path, c.path)) continue;
    actions.splice(actions.indexOf(c), 1);
    actions[actions.indexOf(d)] = { kind: 'move', side: d.side, path: d.path, to: c.path, expect: d.expect, state: c.state, exec: c.exec };
  }
}

function folder(path: string, l: Entry | undefined, r: Entry | undefined, b: BaseEntry | undefined, actions: Action[]) {
  const known = Boolean(b && 'dir' in b);
  const kept = Boolean(b && 'dir' in b && b.kept);
  if (l && r) { if (!known || kept) actions.push({ kind: 'record', path, entry: { dir: true } }); return; }
  if (!l && !r) { if (b) actions.push({ kind: 'forget', path }); return; }
  if (kept) return;
  const has: Side = l ? 'local' : 'remote';
  // Known before and gone from one side: deleted there. Its files are deleted one by one; the folder goes if nothing new is left in it.
  actions.push(known ? { kind: 'rmdir', side: has, path } : { kind: 'mkdir', side: other(has), path });
}

function file(path: string, l: Entry | undefined, r: Entry | undefined, b: { local: FileState; remote: FileState } | undefined, actions: Action[]) {
  const ls = l && stateOf(l), rs = r && stateOf(r);
  const both = () => {
    const pair = { path, local: ls!, remote: rs!, localExec: l!.exec === true, remoteExec: r!.exec === true };
    actions.push(ls!.size === rs!.size ? { kind: 'compare', ...pair } : { kind: 'conflict', ...pair });
  };
  if (!b) {
    if (l && r) both();
    else if (l) actions.push({ kind: 'copy', from: 'local', path, state: ls!, exec: l.exec === true, expect: null });
    else if (r) actions.push({ kind: 'copy', from: 'remote', path, state: rs!, exec: r.exec === true, expect: null });
    return;
  }
  const localChanged = !ls || !same(ls, b.local), remoteChanged = !rs || !same(rs, b.remote);
  if (!localChanged && !remoteChanged) return;
  if (localChanged && !remoteChanged) {
    actions.push(l ? { kind: 'copy', from: 'local', path, state: ls!, exec: l.exec === true, expect: rs! } : { kind: 'delete', side: 'remote', path, expect: rs! });
    return;
  }
  if (!localChanged && remoteChanged) {
    actions.push(r ? { kind: 'copy', from: 'remote', path, state: rs!, exec: r.exec === true, expect: ls! } : { kind: 'delete', side: 'local', path, expect: ls! });
    return;
  }
  // Changed on both sides. Deleted on one and edited on the other: the edit wins.
  if (!l && !r) actions.push({ kind: 'forget', path });
  else if (l && !r) actions.push({ kind: 'copy', from: 'local', path, state: ls!, exec: l.exec === true, expect: null });
  else if (!l && r) actions.push({ kind: 'copy', from: 'remote', path, state: rs!, exec: r.exec === true, expect: null });
  else both();
}

/**
 * The name a conflicted copy takes beside the file: 「报告（冲突副本 MacBook Air 12-08 14.30）.docx」.
 * `taken`: names in use on either side.
 */
export function conflictName(path: string, who: string, at: number, taken: (path: string) => boolean): string {
  const slash = path.lastIndexOf('/');
  const folder = path.slice(0, slash + 1), name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : '';
  const d = new Date(at), pad = (n: number) => String(n).padStart(2, '0');
  const label = `冲突副本 ${who.replace(/[/:]/g, '-').trim() || '另一台电脑'} ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
  for (let n = 1; n < 100; n++) {
    const candidate = `${folder}${stem}（${label}${n > 1 ? ` ${n}` : ''}）${extension}`;
    if (!taken(candidate)) return candidate;
  }
  return `${folder}${stem}（${label} ${Date.now()}）${extension}`;
}

/**
 * Deletions held back for the person: more than a few at once, or most of
 * what was synced, usually means a folder was moved or emptied by mistake.
 */
export function heldDeletions(plan: Plan, baseFiles: number): Record<Side, number> {
  const limit = Math.max(20, Math.ceil(baseFiles * 0.25));
  return { local: plan.deletions.local > limit ? plan.deletions.local : 0, remote: plan.deletions.remote > limit ? plan.deletions.remote : 0 };
}

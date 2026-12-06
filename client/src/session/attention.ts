import { isPending, type InboxItem } from './inboxStore';
import { activityKey, type ActivityState } from './terminalActivity';

/**
 * What wants the person, terminal by terminal: an agent waiting for an
 * answer (`question`), a finished turn nobody has looked at yet (`result`),
 * or one still working (`running`). The sidebar marks terminals with it, the
 * menu bar counts it, ⌘K lists it first and ⌘J walks it.
 *
 * Questions and results are inbox items, marked until read: opening the
 * terminal (or having it on screen) reads them. A question seen but not yet
 * answered stays in the inbox's 待处理; it is not marked again, because a
 * Claude Code prompt is rarely reported as answered and the mark would stay.
 * A terminal that started working again is `running`, not `result`: the
 * old answer is not news anymore. A question outranks both.
 */
export type AttentionKind = 'question' | 'result' | 'running';
export type TerminalRef = { workspaceId: string; surfaceId: string; title: string; workspaceTitle: string; windowId: string | null };
export type AttentionEntry = {
  /** Unique across computers. */
  key: string;
  kind: AttentionKind;
  computerId: string | null;
  workspaceId: string;
  /** Null for a notification that names only the workspace. */
  surfaceId: string | null;
  title: string;
  workspaceTitle: string;
  windowId: string | null;
  /** When it happened (the newest item, or when the turn started). */
  at: number;
  /** The inbox items behind a question or result. */
  itemIds: readonly string[];
};
export type AttentionInput = {
  computerId: string | null;
  items: readonly InboxItem[];
  activity: ActivityState;
  /** Terminals whose names are known (the sidebar's, recent visits). */
  terminals: readonly TerminalRef[];
  now?: number;
};

const ORDER: Record<AttentionKind, number> = { question: 0, result: 1, running: 2 };
/** A question outranks a running turn, which outranks an old result. */
const STRENGTH: Record<AttentionKind, number> = { question: 2, running: 1, result: 0 };

export const terminalKey = (workspaceId: string, surfaceId: string | null) => `${workspaceId}\u0000${surfaceId ?? ''}`;

/** A notification's own words for where it came from: 「工作区 · 终端」 when it says so. */
function namesFrom(item: InboxItem): { title: string; workspaceTitle: string } {
  const parts = (item.subtitle ?? '').split(' · ');
  if (parts.length === 2 && parts[0] && parts[1]) return { workspaceTitle: parts[0], title: parts[1] };
  return { title: item.subtitle || item.title || '终端', workspaceTitle: '工作区' };
}

/** One computer's entries: questions, then results, then running ones; newest first within each. */
export function attentionEntries({ computerId, items, activity, terminals, now = Date.now() }: AttentionInput): AttentionEntry[] {
  const known = new Map(terminals.map((terminal) => [activityKey(terminal), terminal]));
  const workspaces = new Map(terminals.map((terminal) => [terminal.workspaceId, terminal.workspaceTitle]));
  const entries = new Map<string, AttentionEntry>();
  const put = (kind: AttentionKind, workspaceId: string, surfaceId: string | null, at: number, item?: InboxItem) => {
    const key = terminalKey(workspaceId, surfaceId);
    const existing = entries.get(key);
    if (existing && STRENGTH[existing.kind] > STRENGTH[kind]) return;
    if (existing && existing.kind === kind) {
      entries.set(key, { ...existing, at: Math.max(existing.at, at), itemIds: item ? [...existing.itemIds, item.id] : existing.itemIds });
      return;
    }
    const terminal = surfaceId ? known.get(activityKey({ workspaceId, surfaceId })) : undefined;
    const named = item ? namesFrom(item) : undefined;
    entries.set(key, {
      key: `${computerId ?? ''}\u0000${key}`, kind, computerId, workspaceId, surfaceId,
      title: terminal?.title ?? (surfaceId ? named?.title ?? '终端' : '工作区'),
      workspaceTitle: terminal?.workspaceTitle ?? workspaces.get(workspaceId) ?? named?.workspaceTitle ?? '工作区',
      windowId: terminal?.windowId ?? null, at, itemIds: item ? [item.id] : [],
    });
  };
  for (const item of items) {
    if (!item.workspaceId || item.needsInput || item.read || item.resolvedAt) continue;
    put('result', item.workspaceId, item.surfaceId, item.at, item);
  }
  for (const [key, state] of Object.entries(activity)) {
    if (state.status !== 'running') continue;
    let parsed: unknown;
    try { parsed = JSON.parse(key); } catch { continue; }
    if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') continue;
    put('running', parsed[0], parsed[1], state.at);
  }
  for (const item of items) {
    if (!item.workspaceId || !isPending(item) || item.read || (item.snoozedUntil ?? 0) > now) continue;
    put('question', item.workspaceId, item.surfaceId, item.at, item);
  }
  return sortAttention([...entries.values()]);
}

export function sortAttention(entries: readonly AttentionEntry[]): AttentionEntry[] {
  return [...entries].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || b.at - a.at);
}

/** ⌘J's queue: questions, then new results, each the longest-waiting first. The terminal on screen is skipped. */
export function nextAttention(entries: readonly AttentionEntry[], current?: { computerId: string | null; workspaceId: string; surfaceId: string } | null): AttentionEntry | null {
  const onScreen = (entry: AttentionEntry) => current != null && entry.computerId === current.computerId && entry.workspaceId === current.workspaceId
    && (entry.surfaceId === current.surfaceId || entry.surfaceId === null);
  return entries.filter((entry) => entry.kind !== 'running' && !onScreen(entry))
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || a.at - b.at)[0] ?? null;
}

/** The marks of one computer's terminals, and of workspaces whose notifications name no terminal. */
export function attentionMarks(entries: readonly AttentionEntry[]): { terminals: ReadonlyMap<string, AttentionKind>; workspaces: ReadonlyMap<string, AttentionKind> } {
  const terminals = new Map<string, AttentionKind>(), workspaces = new Map<string, AttentionKind>();
  for (const entry of entries) {
    if (entry.surfaceId) terminals.set(terminalKey(entry.workspaceId, entry.surfaceId), entry.kind);
    else if (entry.kind !== 'running') workspaces.set(entry.workspaceId, entry.kind);
  }
  return { terminals, workspaces };
}

/** Counts for the menu bar. */
export function attentionCounts(entries: readonly AttentionEntry[]): Record<AttentionKind, number> {
  const counts = { question: 0, result: 0, running: 0 };
  for (const entry of entries) counts[entry.kind]++;
  return counts;
}

/** The menu bar's title beside its icon: only what is there, e.g. 「▶2 ●1 ?1」; empty when nothing is. */
export function attentionTitle(counts: Record<AttentionKind, number>): string {
  return [counts.running ? `▶${counts.running}` : '', counts.result ? `●${counts.result}` : '', counts.question ? `?${counts.question}` : ''].filter(Boolean).join(' ');
}

/**
 * ⌘K's list for a query: every word must appear in the terminal's or its
 * workspace's name. Names starting with the first word come first; ties keep
 * the given order (what wants attention, then recent visits).
 */
export function matchTerminals<T extends { title: string; workspaceTitle: string; computerName?: string }>(rows: readonly T[], query: string): T[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...rows];
  const scored: { row: T; score: number; index: number }[] = [];
  rows.forEach((row, index) => {
    const title = row.title.toLocaleLowerCase(), workspace = row.workspaceTitle.toLocaleLowerCase();
    const haystack = `${title} ${workspace} ${(row.computerName ?? '').toLocaleLowerCase()}`;
    if (!words.every((word) => haystack.includes(word))) return;
    const first = words[0];
    const score = title.startsWith(first) ? 0 : workspace.startsWith(first) ? 1 : title.includes(first) ? 2 : 3;
    scored.push({ row, score, index });
  });
  return scored.sort((a, b) => a.score - b.score || a.index - b.index).map((item) => item.row);
}

import { useSyncExternalStore } from 'react';

import { attentionEntries, sortAttention, type AttentionEntry, type TerminalRef } from '../session/attention';
import { activityKey } from '../session/terminalActivity';
import type { AppStoreState, InboxWatch, Machine } from './appStore';
import { sessionMemory } from './sessionMemory';
import { orderWorkspaces } from './workspaceOrder';

/** An entry with the name of its computer, for lists that span computers. */
export type AttentionRow = AttentionEntry & { computerName: string };
/** A terminal ⌘K can open. */
export type TerminalRow = TerminalRef & { computerId: string | null; computerName: string };
export type AttentionState = {
  /** Every computer's, questions first. */
  rows: readonly AttentionRow[];
  /** The computer on screen's terminals: recent visits first, then the sidebar's order, then other windows. */
  terminals: readonly TerminalRow[];
};

type Subscribable = { subscribe(listener: () => void): () => void };
type Sources = Subscribable & { getState(): AppStoreState; watchedInboxes(): readonly InboxWatch[] };

const ref = ({ workspaceId, surfaceId, title, workspaceTitle, windowId }: TerminalRef): TerminalRef => ({ workspaceId, surfaceId, title, workspaceTitle, windowId });

/**
 * The terminals this device knows on a computer, each once: recent visits
 * first (unless the computer's lists show they closed), then the window on
 * screen in the sidebar's order, then the other windows'. Names come from the
 * lists when they have them.
 */
export function knownTerminals(machine: Pick<Machine, 'workspaces'> | null, computerId: string | null): TerminalRef[] {
  const memory = computerId ? sessionMemory.computer(computerId) : null;
  const live = machine ? machine.workspaces.activityTargets().map(ref) : [];
  const byKey = new Map(live.map((terminal) => [activityKey(terminal), terminal]));
  const state = machine?.workspaces.getState();
  const recent = (memory?.recent ?? []).filter((entry) => byKey.has(activityKey(entry)) || !state?.known.surfaces[entry.workspaceId]).map(ref);
  const shown = state ? orderWorkspaces(state.workspaces, memory?.order ?? []) : [];
  const pinned = memory?.pinned ?? [];
  const current = [...shown.filter((w) => pinned.includes(w.id)), ...shown.filter((w) => !pinned.includes(w.id))]
    .flatMap((workspace) => (state?.surfaces[workspace.id] ?? []).map((surface) => ({ workspaceId: workspace.id, surfaceId: surface.id, title: surface.title, workspaceTitle: workspace.title, windowId: state?.selectedWindowId ?? null })));
  const seen = new Set<string>();
  const result: TerminalRef[] = [];
  for (const terminal of [...recent, ...current, ...live]) {
    const key = activityKey(terminal);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(byKey.get(key) ?? terminal);
  }
  return result;
}

/**
 * What wants the person on every paired computer: the one on screen (its
 * inbox, terminal activity and lists) and the others' inbox-only
 * connections (`AppStore.watchedInboxes`). Rows of all computers together,
 * questions first; recomputed when any of those stores changes.
 */
export class AttentionStore {
  private state: AttentionState = { rows: [], terminals: [] };
  private signature = '';
  private listeners = new Set<() => void>();
  private wired: { stores: readonly object[]; stop: () => void } = { stores: [], stop: () => {} };
  private scheduled = false;
  private stopApp: () => void;
  private stopMemory: () => void;

  constructor(private app: Sources) {
    this.stopApp = app.subscribe(() => { this.rewire(); this.schedule(); });
    this.stopMemory = sessionMemory.subscribe(() => this.schedule());
    this.rewire();
    this.recompute();
  }
  getState = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  dispose() { this.stopApp(); this.stopMemory(); this.wired.stop(); this.listeners.clear(); }

  private stores(): Subscribable[] {
    const { machine } = this.app.getState();
    const own: (Subscribable | undefined)[] = machine ? [machine.inbox, machine.activity, machine.workspaces] : [];
    return [...own, ...this.app.watchedInboxes().flatMap((watch) => [watch.inbox, watch.activity])].filter((store): store is Subscribable => Boolean(store));
  }
  private rewire() {
    const stores = this.stores();
    if (stores.length === this.wired.stores.length && stores.every((store, index) => store === this.wired.stores[index])) return;
    this.wired.stop();
    const stops = stores.map((store) => store.subscribe(() => this.schedule()));
    this.wired = { stores, stop: () => { for (const stop of stops) stop(); } };
  }
  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; this.recompute(); });
  }
  private recompute() {
    const { machine, computers } = this.app.getState();
    const names = new Map(computers.computers.map((computer) => [computer.id, computer.name]));
    const rows: AttentionRow[] = [];
    let terminals: TerminalRow[] = [];
    if (machine) {
      const computerId = machine.computer?.id ?? null, computerName = (computerId && names.get(computerId)) || '演示';
      const known = knownTerminals(machine, computerId);
      const entries = attentionEntries({ computerId, items: machine.inbox.getState().items, activity: machine.activity?.getState() ?? {}, terminals: known });
      rows.push(...entries.map((entry) => ({ ...entry, computerName })));
      terminals = known.map((terminal) => ({ ...terminal, computerId, computerName }));
    }
    for (const watch of this.app.watchedInboxes()) {
      const entries = attentionEntries({ computerId: watch.computer.id, items: watch.inbox.getState().items, activity: watch.activity.getState(), terminals: knownTerminals(null, watch.computer.id) });
      rows.push(...entries.map((entry) => ({ ...entry, computerName: watch.computer.name })));
    }
    const sorted = sortAttention(rows) as AttentionRow[];
    const signature = JSON.stringify([sorted.map((row) => [row.key, row.kind, row.at, row.title, row.workspaceTitle, row.computerName, row.windowId, row.itemIds.length]),
      terminals.map((t) => [t.computerId, t.workspaceId, t.surfaceId, t.title, t.workspaceTitle, t.windowId])]);
    if (signature === this.signature) return;
    this.signature = signature;
    this.state = { rows: sorted, terminals };
    for (const listener of this.listeners) listener();
  }
}

let shared: AttentionStore | null = null;
/** The app's one store, made on first use (the desktop's menu bar, ⌘K, ⌘J). */
export function attentionStore(): AttentionStore {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return shared ??= new AttentionStore((require('./appStore') as typeof import('./appStore')).appStore);
}
export function useAttention(): AttentionState {
  const store = attentionStore();
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

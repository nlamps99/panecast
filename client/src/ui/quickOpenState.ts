import { useSyncExternalStore } from 'react';

/**
 * ⌘K's panel (open or not) and the short line the desktop window shows when
 * ⌘J, ⌘K or the menu bar have nothing to open or could not open it.
 */
type State = { open: boolean; notice: { text: string; seq: number } | null };
let state: State = { open: false, notice: null };
let seq = 0;
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const get = () => state;

export function useQuickOpen(): State { return useSyncExternalStore(subscribe, get, get); }
export function quickOpenState(): State { return state; }
export function setQuickOpen(open: boolean): void { if (open !== state.open) set({ open }); }
export function showNotice(text: string): void { set({ notice: { text, seq: ++seq } }); }
export function clearNotice(seqToClear: number): void { if (state.notice?.seq === seqToClear) set({ notice: null }); }

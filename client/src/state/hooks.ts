import { useSyncExternalStore } from 'react';

import type { ConnectionStatus } from '../protocol/connection';
import type { ActivityState } from '../session/terminalActivity';
import type { StatusSource } from '../session/terminalSession';
import { appStore, type AppStoreState, type InboxWatch, type Machine } from './appStore';

export function useAppState(): AppStoreState {
  return useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
}

/** The connected Mac (or demo). Only call under the tabs, which exist only while one is ready. */
export function useMachine(): Machine {
  const { machine } = useAppState();
  if (!machine) throw new Error('useMachine used without a machine');
  return machine;
}

type Store<T> = { getState(): T; subscribe(listener: () => void): () => void };

/** Reads one of the session stores (`TerminalSession`, `WorkspaceStore`, `InboxStore`). */
export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

const IDLE: ConnectionStatus = { state: 'idle' };
const noSubscription = () => () => {};

/** `null` (no machine, e.g. while the last computer is being removed) reads as idle. */
export function useConnectionStatus(source: StatusSource | null): ConnectionStatus {
  const subscribe = source ? (listener: () => void) => source.onStatus(listener) : noSubscription;
  const get = () => source?.status ?? IDLE;
  return useSyncExternalStore(subscribe, get, get);
}

const watchedInboxes = () => appStore.watchedInboxes();
/** The other paired computers' inbox-only connections (`AppStore.watchedInboxes`). */
export function useWatchedInboxes(): readonly InboxWatch[] {
  return useSyncExternalStore(appStore.subscribe, watchedInboxes, watchedInboxes);
}

type ActivityByComputer = Readonly<Record<string, ActivityState>>;
const activitySnapshots = new WeakMap<readonly InboxWatch[], { states: ActivityState[]; value: ActivityByComputer }>();
const activitySubscriptions = new WeakMap<readonly InboxWatch[], (listener: () => void) => () => void>();

/** Each watched computer's terminal status, by computer id; a new object only when one of them changes. */
export function useWatchedActivity(watches: readonly InboxWatch[]): ActivityByComputer {
  let subscribe = activitySubscriptions.get(watches);
  if (!subscribe) {
    subscribe = (listener) => {
      const stops = watches.map((watch) => watch.activity.subscribe(listener));
      return () => { for (const stop of stops) stop(); };
    };
    activitySubscriptions.set(watches, subscribe);
  }
  const get = () => {
    const states = watches.map((watch) => watch.activity.getState());
    const cached = activitySnapshots.get(watches);
    if (cached && states.every((state, index) => state === cached.states[index])) return cached.value;
    const value = Object.fromEntries(watches.map((watch, index) => [watch.computer.id, states[index]]));
    activitySnapshots.set(watches, { states, value });
    return value;
  };
  return useSyncExternalStore(subscribe, get, get);
}


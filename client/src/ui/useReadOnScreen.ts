import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import type { Machine } from '../state/appStore';

/** Whether the person can see the app: the window in front on the desktop, the app active on a phone. */
function inFront(): boolean {
  if (Platform.OS === 'web') return typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus();
  return AppState.currentState === 'active';
}

/**
 * A result or question that arrives for the terminal on screen is seen as it
 * arrives: its inbox items are read, so it gets no mark (session/attention.ts).
 * The same when the window comes back to the front on that terminal, or the
 * terminal is chosen from its tab rather than the sidebar.
 */
export function useReadOnScreen(machine: Machine | null, pathname: string): void {
  const route = useRef(pathname);
  useEffect(() => { route.current = pathname; }, [pathname]);
  useEffect(() => {
    if (!machine) return;
    const check = () => {
      const target = machine.session.getState().target;
      if (!target || route.current !== '/terminal' || !inFront()) return;
      machine.inbox.markTerminalRead(target.workspaceId, target.surfaceId);
    };
    const stops = [machine.inbox.subscribe(check), machine.session.subscribe(check)];
    const app = AppState.addEventListener('change', check);
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('focus', check);
      document.addEventListener('visibilitychange', check);
    }
    check();
    return () => {
      for (const stop of stops) stop();
      app.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('focus', check);
        document.removeEventListener('visibilitychange', check);
      }
    };
  }, [machine]);
  // A move to the terminal page counts too.
  useEffect(() => {
    if (!machine || pathname !== '/terminal' || !inFront()) return;
    const target = machine.session.getState().target;
    if (target) machine.inbox.markTerminalRead(target.workspaceId, target.surfaceId);
  }, [machine, pathname]);
}

import { useEffect } from 'react';

import { desktopBridge } from '../platform/desktop';
import type { RpcChannel } from '../session/terminalSession';
import { appStore } from '../state/appStore';

/** Keyboard or mouse used this recently, anywhere on this computer: the person is here. */
const ACTIVE_SECONDS = 120;
const EVERY_MS = 30_000;

/**
 * Desktop: while the person is using this computer, tells each paired
 * computer's gateway so (`client.presence`, every 30 s). The gateway then
 * keeps their phone quiet: this window already shows what finished, and a
 * question goes to the phone only if they step away without answering it
 * (relay-tmux hub/presence.mjs, cmux-alerts.mjs). Where the app cannot read
 * the computer's idle time (Windows), a focused window counts instead.
 * Older gateways refuse the call; that is ignored.
 */
export function presenceChannels(): RpcChannel[] {
  const { machine } = appStore.getState();
  const channels: RpcChannel[] = [];
  if (machine?.mode === 'relay' && machine.computer && !machine.computer.share) channels.push(machine.channel);
  for (const watch of appStore.watchedInboxes()) if (!watch.computer.share) channels.push(watch.channel);
  return channels;
}

export async function personIsHere(idleSeconds: (() => Promise<number | null>) | undefined, focused: () => boolean): Promise<boolean> {
  const idle = await Promise.resolve().then(() => idleSeconds?.() ?? null).catch(() => null);
  return typeof idle === 'number' && Number.isFinite(idle) ? idle < ACTIVE_SECONDS : focused();
}

export function usePresenceReport(): void {
  useEffect(() => {
    const bridge = desktopBridge();
    if (!bridge) return;
    let stopped = false;
    const report = async () => {
      const here = await personIsHere(bridge.idleSeconds, () => typeof document !== 'undefined' && document.hasFocus());
      if (!here || stopped) return;
      for (const channel of presenceChannels()) {
        if (channel.isOpen) void channel.call('client.presence', { active: true }, 5_000).catch(() => {});
      }
    };
    void report();
    const timer = setInterval(() => { void report(); }, EVERY_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, []);
}

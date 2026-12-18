import { useEffect, useState } from 'react';

import { RpcCallError } from '../protocol/connection';
import { latestTurnImages, sameImages } from '../session/conversationImages';
import type { AgentImage, AgentItem } from '../session/sourceStore';
import { parseTerminalHead } from '../session/terminalRepository';
import type { SurfaceTarget } from '../session/terminalSession';
import type { Machine } from '../state/appStore';

export type ConversationImages = { label: string; images: readonly AgentImage[] };

const NONE: ConversationImages = { label: '', images: [] };
/** While the agent works, and while it waits. */
const ACTIVE_MS = 3000, IDLE_MS = 8000;
/** A terminal with no conversation (a shell), or a read that failed. */
const UNBOUND_MS = 60_000, RETRY_MS = 15_000;
/** A gateway that predates `terminal.conversation`. */
const UNSUPPORTED_MS = 5 * 60_000;

/**
 * The images of the latest turn of the conversation this terminal runs (a
 * Codex or Claude Code session), for the terminal view: the agent's TUI
 * shows only text, so these would otherwise be out of reach there. Reads the
 * conversation's head through the shared repository (small delta answers
 * when nothing changed) only while `enabled`: the terminal view of the
 * terminal on screen. 对话 and 纯净 show the images in the conversation itself.
 */
export function useConversationImages(machine: Machine, target: SurfaceTarget | null, enabled: boolean): ConversationImages {
  const workspaceId = target?.workspaceId, surfaceId = target?.surfaceId;
  // Kept with the terminal it is for: another terminal, or none, reads as no images.
  const key = enabled && workspaceId && surfaceId ? `${workspaceId}\u0000${surfaceId}` : null;
  const [found, setFound] = useState<{ key: string | null; value: ConversationImages }>({ key: null, value: NONE });
  const { channel, terminalRepository } = machine;
  useEffect(() => {
    if (!key || !workspaceId || !surfaceId) return;
    const surface = { workspaceId, surfaceId };
    const show = (value: ConversationImages) => setFound((old) => {
      const current = old.key === key ? old.value : NONE;
      if (current.label === value.label && sameImages(current.images, value.images)) return old.key === key ? old : { key, value: current };
      return { key, value };
    });
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const next = (delay: number) => { if (!stopped) timer = setTimeout(() => { void read(); }, delay); };
    const read = async () => {
      if (!channel.isOpen) { next(RETRY_MS); return; }
      try {
        // Not foreground: the repository keeps that for the conversation 对话 views, and cancels others.
        const raw = terminalRepository
          ? await terminalRepository.readHead(surface)
          : await channel.call('terminal.conversation', { workspace_id: workspaceId, surface_id: surfaceId, limit: 40 }, 15_000);
        if (stopped) return;
        const head = parseTerminalHead(raw);
        if (!head) { show(NONE); next(UNBOUND_MS); return; }
        const label = typeof head.name === 'string' && head.name ? head.name : '对话';
        show({ label, images: latestTurnImages(head.items as AgentItem[]) });
        next(head.active === true ? ACTIVE_MS : IDLE_MS);
      } catch (error) {
        if (stopped) return;
        next(error instanceof RpcCallError && ['method_not_found', '-32601'].includes(error.code) ? UNSUPPORTED_MS : RETRY_MS);
      }
    };
    void read();
    // A reconnect reads again at once rather than at the next tick.
    const stop = channel.onStatus((status) => {
      if (status.state !== 'open' || stopped) return;
      if (timer) clearTimeout(timer);
      void read();
    });
    return () => { stopped = true; if (timer) clearTimeout(timer); stop(); };
  }, [key, workspaceId, surfaceId, channel, terminalRepository]);
  return found.key === key && key ? found.value : NONE;
}

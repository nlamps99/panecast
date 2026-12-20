import { useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { MONO_ADVANCE_EM } from '../ui/theme';
import type { RpcChannel, SurfaceTarget } from './terminalSession';

export const PHONE_VIEWPORT_CLIENT_ID = 'panecast-phone';
const SIDE_PADDING = 8;
const LIST_BOTTOM_PADDING = 4;

export type PhoneGrid = { columns: number; rows: number };

/**
 * Computes the character grid `(columns, rows)` that fits inside the phone's
 * terminal pane at the current font size and line-height multiplier.
 */
export function computePhoneGrid({
  width,
  height,
  fontSize,
  lineHeightMultiplier = 1.35,
}: {
  width: number;
  height: number;
  fontSize: number;
  lineHeightMultiplier?: number;
}): PhoneGrid | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 120 || height < 80) return null;
  const cols = Math.floor((width - SIDE_PADDING * 2 - 1) / (fontSize * MONO_ADVANCE_EM));
  const lineHeight = Math.max(12, Math.round(fontSize * lineHeightMultiplier));
  const rows = Math.floor((height - LIST_BOTTOM_PADDING) / lineHeight);
  return {
    columns: Math.max(20, Math.min(500, cols)),
    rows: Math.max(5, Math.min(300, rows)),
  };
}

function isUnsupportedError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? '');
  const message = String((error as { message?: unknown })?.message ?? error ?? '');
  return code === 'method_not_found' || code === 'not_supported' || code === '-32601' || /不支持\s*terminal\.viewport|method_not_found/i.test(message);
}

/**
 * Manages temporary phone terminal size claims (`terminal.viewport`) for one
 * device session. Automatically clears the previous claim whenever the user
 * turns off Fit-to-Phone, switches terminals, backgrounds the app, or unmounts.
 */
export class PhoneViewportController {
  private activeClaim: { channel: RpcChannel; target: SurfaceTarget; grid: PhoneGrid } | null = null;
  private generation = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  nextGeneration(): number {
    this.generation = Math.max(this.generation + 1, this.now());
    return this.generation;
  }

  get claimedGrid(): PhoneGrid | null {
    return this.activeClaim?.grid ?? null;
  }

  async sync(params: {
    enabled: boolean;
    channel: RpcChannel | null;
    target: SurfaceTarget | null;
    grid: PhoneGrid | null;
  }): Promise<{ unsupported?: boolean }> {
    const { enabled, channel, target, grid } = params;
    const prev = this.activeClaim;
    const sameTarget =
      prev !== null &&
      prev.channel === channel &&
      target !== null &&
      prev.target.workspaceId === target.workspaceId &&
      prev.target.surfaceId === target.surfaceId;

    if (prev && (!enabled || !channel || !target || !grid || !sameTarget)) {
      this.activeClaim = null;
      await prev.channel
        .call('terminal.viewport', {
          workspace_id: prev.target.workspaceId,
          surface_id: prev.target.surfaceId,
          client_id: PHONE_VIEWPORT_CLIENT_ID,
          clear: true,
          viewport_generation: this.nextGeneration(),
        })
        .catch(() => {});
    }

    if (!enabled || !channel || !target || !grid) return {};
    if (sameTarget && prev && prev.grid.columns === grid.columns && prev.grid.rows === grid.rows) {
      return {};
    }

    try {
      await channel.call('terminal.viewport', {
        workspace_id: target.workspaceId,
        surface_id: target.surfaceId,
        client_id: PHONE_VIEWPORT_CLIENT_ID,
        viewport_columns: grid.columns,
        viewport_rows: grid.rows,
        viewport_generation: this.nextGeneration(),
      });
      this.activeClaim = { channel, target: { ...target }, grid: { ...grid } };
      return {};
    } catch (error) {
      if (isUnsupportedError(error)) return { unsupported: true };
      return {};
    }
  }

  async release(): Promise<void> {
    await this.sync({ enabled: false, channel: null, target: null, grid: null });
  }
}

export function usePhoneViewport({
  enabled,
  onDisable,
  onUnsupported,
  channel,
  target,
  active,
  connected,
  readOnly,
  width,
  height,
  fontSize,
  lineHeightMultiplier,
}: {
  enabled: boolean;
  onDisable: () => void;
  onUnsupported: (message: string) => void;
  channel: RpcChannel;
  target: SurfaceTarget | null;
  active: boolean;
  connected: boolean;
  readOnly: boolean;
  width: number;
  height: number;
  fontSize: number;
  lineHeightMultiplier: number;
}): PhoneGrid | null {
  const [controller] = useState(() => new PhoneViewportController());
  const [appForeground, setAppForeground] = useState(() => AppState?.currentState !== 'background' && AppState?.currentState !== 'inactive');
  const callbacksRef = useRef({ onDisable, onUnsupported });

  useEffect(() => {
    callbacksRef.current = { onDisable, onUnsupported };
  }, [onDisable, onUnsupported]);

  useEffect(() => {
    if (!AppState?.addEventListener) return;
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      setAppForeground(next === 'active');
    });
    return () => sub.remove();
  }, []);

  const grid = computePhoneGrid({ width, height, fontSize, lineHeightMultiplier });
  const shouldClaim = enabled && active && connected && !readOnly && appForeground && target !== null && grid !== null;
  const workspaceId = target?.workspaceId ?? null;
  const surfaceId = target?.surfaceId ?? null;
  const cols = grid?.columns ?? 0;
  const rows = grid?.rows ?? 0;

  useEffect(() => {
    const nextTarget = workspaceId && surfaceId ? { workspaceId, surfaceId } : null;
    const nextGrid = cols > 0 && rows > 0 ? { columns: cols, rows } : null;
    if (!shouldClaim) {
      void controller.sync({ enabled: false, channel, target: nextTarget, grid: nextGrid });
      return;
    }
    const timer = setTimeout(() => {
      void controller.sync({ enabled: true, channel, target: nextTarget, grid: nextGrid }).then((res) => {
        if (res.unsupported) {
          callbacksRef.current.onDisable();
          callbacksRef.current.onUnsupported('当前电脑网关暂不支持适配手机宽度，请更新电脑端网关');
        }
      });
    }, 100);
    return () => clearTimeout(timer);
  }, [controller, shouldClaim, channel, workspaceId, surfaceId, cols, rows]);

  useEffect(() => () => {
    void controller.release();
  }, [controller]);

  return shouldClaim ? grid : null;
}

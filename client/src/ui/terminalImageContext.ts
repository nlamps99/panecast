import { createContext, useContext } from 'react';
import type { RpcChannel, SurfaceTarget } from '../session/terminalSession';

export type TerminalImageContextValue = {
  channel: RpcChannel;
  target: SurfaceTarget | null;
  /** A terminal sibling in the same workspace, used when the active tab is a filePreview panel without its own cwd. */
  fallbackSurfaceId: string | null;
  windowId: string | null;
  shared: boolean;
  connected: boolean;
  openPath(path: string, label?: string): void;
  openUri(uri: string, label?: string): void;
  openSnapshot(label?: string): void;
};

export const TerminalImageContext = createContext<TerminalImageContextValue | null>(null);

export function useTerminalImages(): TerminalImageContextValue | null {
  return useContext(TerminalImageContext);
}

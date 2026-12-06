import type { ConnectionStatus } from '../protocol/connection';
import type { SurfaceInfo, WorkspaceInfo } from '../session/surfaces';
import { orderWorkspaces } from '../state/workspaceOrder';

/**
 * The sidebar's workspaces: pinned first, then in the sidebar's own order
 * (state/workspaceOrder.ts), which moves only when the person drags a
 * workspace or one of its terminals finishes a turn. cmux's own reordering
 * and running terminals do not move rows; a running terminal only shows its
 * spinner. ⌘⌥↑ / ⌘⌥↓ walk this same list.
 */
export function sidebarWorkspaces(
  workspaces: readonly WorkspaceInfo[],
  surfaces: Readonly<Record<string, readonly SurfaceInfo[]>>,
  pinned: readonly string[],
  order: readonly string[] = [],
  query = '',
): WorkspaceInfo[] {
  const needle = query.trim().toLocaleLowerCase();
  const matches = (workspace: WorkspaceInfo) => !needle || workspace.title.toLocaleLowerCase().includes(needle)
    || (surfaces[workspace.id] ?? []).some((surface) => surface.title.toLocaleLowerCase().includes(needle));
  const arranged = orderWorkspaces(workspaces, order);
  return [...arranged.filter((w) => pinned.includes(w.id)), ...arranged.filter((w) => !pinned.includes(w.id))].filter(matches);
}

/** What the sidebar says when it lists nothing; null while it lists something. */
export function sidebarEmptyText({ status, loaded, total, shown }: { status: ConnectionStatus; loaded: boolean; total: number; shown: number }): string | null {
  if (shown > 0) return null;
  if (total > 0) return '没有匹配的工作区';
  if (status.state === 'open') return loaded ? '没有工作区' : '正在加载…';
  if (status.state === 'connecting' && status.attempt === 0) return '正在加载…';
  return '未连接';
}

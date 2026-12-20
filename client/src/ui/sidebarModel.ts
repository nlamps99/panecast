import { useSyncExternalStore } from 'react';
import type { ConnectionStatus } from '../protocol/connection';
import type { SurfaceInfo, WorkspaceInfo } from '../session/surfaces';
import { orderWorkspaces } from '../state/workspaceOrder';
import { colors } from './theme';

export type WorkspaceSection =
  | { kind: 'ungrouped'; key: string; workspaces: WorkspaceInfo[] }
  | {
      kind: 'group';
      key: string;
      groupId: string;
      title: string;
      color: string | null;
      collapsed: boolean;
      totalCount: number;
      workspaces: WorkspaceInfo[];
    };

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
  const matches = (workspace: WorkspaceInfo) => !needle
    || workspace.title.toLocaleLowerCase().includes(needle)
    || (workspace.groupTitle ?? '').toLocaleLowerCase().includes(needle)
    || (surfaces[workspace.id] ?? []).some((surface) => surface.title.toLocaleLowerCase().includes(needle));
  const isPinned = (w: WorkspaceInfo) => pinned.includes(w.id) || w.pinned === true;
  const arranged = orderWorkspaces(workspaces, order);
  return [...arranged.filter(isPinned), ...arranged.filter((w) => !isPinned(w))].filter(matches);
}

/**
 * Groups ordered workspaces into ungrouped runs and collapsible cmux 2.0
 * workspace group sections. Pinned workspaces always remain ungrouped at top;
 * an active search query temporarily expands matching groups.
 */
export function groupWorkspaceSections(
  workspaces: readonly WorkspaceInfo[],
  pinned: readonly string[],
  collapsedOverrides: Readonly<Record<string, boolean>> = {},
  filtering = false,
): WorkspaceSection[] {
  if (!workspaces.some((w) => Boolean(w.groupId) && !pinned.includes(w.id) && !w.pinned)) {
    return workspaces.length ? [{ kind: 'ungrouped', key: 'all', workspaces: [...workspaces] }] : [];
  }
  const sections: WorkspaceSection[] = [];
  const groupMap = new Map<string, {
    title: string;
    color: string | null;
    defaultCollapsed: boolean;
    members: WorkspaceInfo[];
  }>();
  let looseRun: WorkspaceInfo[] = [];
  let looseIndex = 0;

  const flushLoose = () => {
    if (!looseRun.length) return;
    sections.push({ kind: 'ungrouped', key: `loose-${looseIndex++}`, workspaces: looseRun });
    looseRun = [];
  };

  for (const ws of workspaces) {
    const isPinned = pinned.includes(ws.id) || ws.pinned === true;
    if (isPinned || !ws.groupId) {
      looseRun.push(ws);
      continue;
    }
    flushLoose();
    let bucket = groupMap.get(ws.groupId);
    if (!bucket) {
      bucket = {
        title: ws.groupTitle || ws.groupId,
        color: ws.groupColor ?? null,
        defaultCollapsed: ws.groupCollapsed === true,
        members: [],
      };
      groupMap.set(ws.groupId, bucket);
      sections.push({
        kind: 'group',
        key: `group:${ws.groupId}`,
        groupId: ws.groupId,
        title: bucket.title,
        color: bucket.color,
        collapsed: false,
        totalCount: 0,
        workspaces: [],
      });
    }
    bucket.members.push(ws);
  }
  flushLoose();

  return sections.map((section) => {
    if (section.kind !== 'group') return section;
    const bucket = groupMap.get(section.groupId)!;
    const collapsed = filtering
      ? false
      : Object.hasOwn(collapsedOverrides, section.groupId)
      ? collapsedOverrides[section.groupId]
      : bucket.defaultCollapsed;
    return {
      ...section,
      collapsed,
      totalCount: bucket.members.length,
      workspaces: collapsed ? [] : bucket.members,
    };
  });
}

const NAMED_GROUP_COLORS: Readonly<Record<string, string>> = {
  blue: colors.blue,
  sky: colors.blue,
  cyan: colors.cyan,
  teal: colors.cyan,
  green: colors.green,
  emerald: colors.green,
  yellow: colors.yellow,
  amber: colors.yellow,
  orange: colors.orange,
  red: colors.red,
  rose: colors.red,
  pink: colors.magenta,
  purple: colors.magenta,
  violet: colors.magenta,
  magenta: colors.magenta,
  gray: colors.muted,
  grey: colors.muted,
};

export function resolveGroupColor(raw: string | null | undefined): string {
  if (!raw) return colors.blue;
  const trimmed = raw.trim();
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return trimmed;
  return NAMED_GROUP_COLORS[trimmed.toLowerCase()] ?? colors.blue;
}

let groupFoldsByComputer: Record<string, Record<string, boolean>> = {};
const EMPTY_FOLDS: Readonly<Record<string, boolean>> = {};
const foldListeners = new Set<() => void>();
const subscribeFolds = (listener: () => void) => {
  foldListeners.add(listener);
  return () => { foldListeners.delete(listener); };
};

export function workspaceGroupFolds(computerId: string): Readonly<Record<string, boolean>> {
  return groupFoldsByComputer[computerId] ?? EMPTY_FOLDS;
}

export function useWorkspaceGroupFolds(computerId: string): Readonly<Record<string, boolean>> {
  return useSyncExternalStore(
    subscribeFolds,
    () => workspaceGroupFolds(computerId),
    () => EMPTY_FOLDS,
  );
}

export function setWorkspaceGroupFold(computerId: string, groupId: string, collapsed: boolean): void {
  const current = groupFoldsByComputer[computerId] ?? {};
  if (current[groupId] === collapsed) return;
  groupFoldsByComputer = {
    ...groupFoldsByComputer,
    [computerId]: { ...current, [groupId]: collapsed },
  };
  for (const listener of foldListeners) listener();
}

/** What the sidebar says when it lists nothing; null while it lists something. */
export function sidebarEmptyText({ status, loaded, total, shown }: { status: ConnectionStatus; loaded: boolean; total: number; shown: number }): string | null {
  if (shown > 0) return null;
  if (total > 0) return '没有匹配的工作区';
  if (status.state === 'open') return loaded ? '没有工作区' : '正在加载…';
  if (status.state === 'connecting' && status.attempt === 0) return '正在加载…';
  return '未连接';
}

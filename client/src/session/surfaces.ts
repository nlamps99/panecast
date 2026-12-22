import type { RpcChannel, SurfaceTarget } from './terminalSession';

/**
 * `shared`: a window someone shared with a key. It takes input like `control`
 * and may gain and lose terminals, but always keeps one; the workspace itself
 * cannot be created, renamed or closed from here.
 */
export type Access = 'read' | 'control' | 'shared';
/** Whether workspaces and terminals here may be created, renamed or closed. */
export function canManage(item: { access?: Access } | null | undefined): boolean {
  return item?.access !== 'read' && item?.access !== 'shared';
}

/**
 * Whether one of `count` terminals in this workspace may be closed. Closing
 * the last terminal closes its workspace, which a shared window cannot.
 */
export function canCloseTerminal(workspace: { access?: Access } | null | undefined, count: number): boolean {
  if (workspace?.access === 'read' || !workspace) return false;
  return workspace.access !== 'shared' || count > 1;
}

export type WorkspaceInfo = {
  id: string;
  title: string;
  index: number;
  selected: boolean;
  sourceId?: string;
  access?: Access;
  pinned?: boolean;
  groupId?: string;
  groupTitle?: string;
  groupColor?: string;
  groupCollapsed?: boolean;
};
export type SurfaceInfo = {
  id: string;
  title: string;
  index: number;
  focused: boolean;
  type: string;
  filePath?: string;
  /** cmux 2.0 exposes these chats as terminals, but each write submits a whole message. */
  cmuxChat?: 'chief' | 'agent';
  /** Older gateways use the inter-agent channel except for sessions started by Chief. */
  legacyAgentInput?: boolean;
};

export function isTerminalSurface(surface: { type?: string } | null | undefined): boolean {
  return !surface?.type || surface.type === 'terminal';
}

const IMAGE_PREVIEW_EXT = /\.(png|jpe?g|gif|webp|heic|heif|bmp|ico|avif)$/i;

/** Short badge for native cmux chats and preview panels. */
export function surfaceKindBadge(surface: Partial<SurfaceInfo> | null | undefined): string | null {
  if (surface?.cmuxChat === 'chief') return 'Chief';
  if (surface?.cmuxChat === 'agent') return 'Agent';
  if (!surface || isTerminalSurface(surface)) return null;
  if (surface.type === 'markdown') return '文档';
  if (surface.type === 'filepreview') {
    return IMAGE_PREVIEW_EXT.test(surface.filePath ?? surface.title ?? '') ? '图片' : '预览';
  }
  return '面板';
}
/** A cmux window. `key` is cmux's key (frontmost) window. */
export type WindowInfo = { id: string; ref: string; index: number; workspaceCount: number | null; key: boolean; sourceId?: string; access?: Access };
/** One window's workspaces; `windowId` is the window cmux says it listed, when it says. */
export type WorkspaceListing = { windowId: string | null; workspaces: WorkspaceInfo[] };

/**
 * cmux's windows, in order. Older cmux builds do not implement `window.list`;
 * the call then rejects and callers fall back to the key window.
 */
export async function listWindows(channel: RpcChannel): Promise<WindowInfo[]> {
  const result = await channel.call('window.list', {});
  return arrayField(result, 'windows')
    .map((item, position): WindowInfo | null => {
      if (!isObject(item)) return null;
      const id = stringField(item, 'id') ?? stringField(item, 'window_id');
      if (!id) return null;
      return {
        id,
        ref: stringField(item, 'ref') ?? id,
        index: numberField(item, 'index') ?? position,
        workspaceCount: numberField(item, 'workspace_count') ?? numberField(item, 'workspaceCount') ?? null,
        // cmux calls it `key`, as in key window, not `is_key`.
        key: item.key === true,
        ...(typeof item.source_id === 'string' ? { sourceId: item.source_id } : {}),
        ...(item.access === 'read' || item.access === 'control' || item.access === 'shared' ? { access: item.access } : {}),
      };
    })
    .filter((w): w is WindowInfo => w !== null)
    .sort((a, b) => a.index - b.index);
}

/**
 * `workspace.list` covers one cmux window: `windowId`'s, or the key window's
 * without it. Field names follow `docs/specs/cmux-payload-samples/`.
 */
export async function listWorkspaces(channel: RpcChannel, windowId?: string | null): Promise<WorkspaceInfo[]> {
  return (await listWorkspacesIn(channel, windowId)).workspaces;
}

/** Like `listWorkspaces`, plus the window cmux reports having listed. */
export async function listWorkspacesIn(channel: RpcChannel, windowId?: string | null): Promise<WorkspaceListing> {
  const result = await channel.call('workspace.list', windowId ? { window_id: windowId } : {});
  return {
    windowId: isObject(result) ? (stringField(result, 'window_id') ?? null) : null,
    workspaces: parseWorkspaces(result),
  };
}

/** cmux windows have no names; `window:2` becomes 窗口 2. */
export function windowLabel(window: WindowInfo): string {
  const match = /^window:(.+)$/.exec(window.ref);
  if (match) return `窗口 ${match[1]}`;
  return window.ref === window.id ? `窗口 ${window.index + 1}` : window.ref;
}

function parseWorkspaces(result: unknown): WorkspaceInfo[] {
  const raw = arrayField(result, 'workspaces');
  return raw
    .map((item, position): WorkspaceInfo | null => {
      if (!isObject(item)) return null;
      const id = stringField(item, 'id') ?? stringField(item, 'workspace_id');
      if (!id) return null;
      const groupId = stringField(item, 'group_id') ?? stringField(item, 'groupId');
      const groupTitle = stringField(item, 'group_title') ?? stringField(item, 'groupTitle');
      const groupColor = stringField(item, 'group_color') ?? stringField(item, 'groupColor');
      const groupCollapsed = typeof item.group_collapsed === 'boolean'
        ? item.group_collapsed
        : typeof item.groupCollapsed === 'boolean'
        ? item.groupCollapsed
        : undefined;
      return {
        id,
        title: stringField(item, 'title') ?? stringField(item, 'name') ?? id,
        index: numberField(item, 'index') ?? position,
        selected: item.selected === true,
        ...(typeof item.source_id === 'string' ? { sourceId: item.source_id } : {}),
        ...(item.access === 'read' || item.access === 'control' || item.access === 'shared' ? { access: item.access } : {}),
        ...(item.pinned === true ? { pinned: true } : {}),
        ...(groupId ? { groupId } : {}),
        ...(groupId && groupTitle ? { groupTitle } : {}),
        ...(groupId && groupColor ? { groupColor } : {}),
        ...(groupId && groupCollapsed !== undefined ? { groupCollapsed } : {}),
      };
    })
    .filter((w): w is WorkspaceInfo => w !== null)
    .sort((a, b) => a.index - b.index);
}

/**
 * A workspace's terminals. `windowId` is the window its workspace list came
 * from: cmux looks workspaces up in one window, so without it a workspace in
 * a window other than the key one may not be found.
 */
export async function listSurfaces(channel: RpcChannel, workspaceId: string, windowId?: string | null): Promise<SurfaceInfo[]> {
  const result = await channel.call('surface.list', windowId ? { workspace_id: workspaceId, window_id: windowId } : { workspace_id: workspaceId });
  const raw = arrayField(result, 'surfaces');
  return raw
    .map((item, position): SurfaceInfo | null => {
      if (!isObject(item)) return null;
      const id = stringField(item, 'id') ?? stringField(item, 'surface_id');
      if (!id) return null;
      const rawType = (stringField(item, 'type') ?? 'terminal').toLowerCase();
      const type = rawType === 'file_preview' || rawType === 'filepreview' ? 'filepreview' : rawType;
      const filePath = stringField(item, 'file_path');
      const chat = type === 'terminal' && isObject(item.cmux_chat) ? item.cmux_chat : undefined;
      return {
        id,
        title: stringField(item, 'title') ?? id,
        index: numberField(item, 'index') ?? position,
        focused: item.focused === true,
        type,
        ...(filePath ? { filePath } : {}),
        ...(chat?.kind === 'chief' || chat?.kind === 'agent' ? { cmuxChat: chat.kind } : {}),
        ...(chat?.kind === 'agent' && chat.direct_input !== true && chat.chief_managed !== true ? { legacyAgentInput: true } : {}),
      };
    })
    .filter((s): s is SurfaceInfo => s !== null && (s.type === 'terminal' || s.type === 'filepreview' || s.type === 'markdown'))
    .sort((a, b) => a.index - b.index);
}

/** The workspace cmux has selected and its focused terminal, falling back to the first of each. */
export async function pickDefaultTarget(channel: RpcChannel): Promise<SurfaceTarget | null> {
  const workspaces = await listWorkspaces(channel);
  const ordered = [...workspaces.filter((w) => w.selected), ...workspaces.filter((w) => !w.selected)];
  for (const workspace of ordered) {
    const surfaces = await listSurfaces(channel, workspace.id);
    const surface = surfaces.find((s) => s.focused && isTerminalSurface(s))
      ?? surfaces.find((s) => s.focused)
      ?? surfaces.find(isTerminalSurface)
      ?? surfaces[0];
    if (surface) return { workspaceId: workspace.id, surfaceId: surface.id };
  }
  return null;
}

function arrayField(value: unknown, key: string): unknown[] {
  if (!isObject(value)) return [];
  const field = value[key];
  return Array.isArray(field) ? field : [];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key];
  return typeof field === 'string' && field.length > 0 ? field : undefined;
}

function numberField(value: Record<string, unknown>, key: string): number | undefined {
  const field = value[key];
  return typeof field === 'number' && Number.isFinite(field) ? field : undefined;
}

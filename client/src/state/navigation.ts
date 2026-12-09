import { router } from 'expo-router';

import { appStore, type Machine } from './appStore';
import { RpcCallError } from '../protocol/connection';
import { listSurfaces } from '../session/surfaces';
import { sessionMemory, type RecentTerminal } from './sessionMemory';

/**
 * Opens a terminal: subscribe to it, mark what it reported read (not its
 * neighbours': their new results stay marked), and switch to the terminal tab.
 */
export function openSurface(machine: Machine, workspaceId: string, surfaceId: string, knownWindowId: string | null = null): void {
  machine.session.setTarget({ workspaceId, surfaceId });
  if (machine.computer) {
    const state = machine.workspaces.getState();
    const workspace = state.workspaces.find((w) => w.id === workspaceId) ?? state.known.workspaces[workspaceId];
    const surface = (state.surfaces[workspaceId] ?? state.known.surfaces[workspaceId] ?? []).find((s) => s.id === surfaceId);
    sessionMemory.visit(machine.computer.id, { workspaceId, surfaceId, title: surface?.title ?? '终端', workspaceTitle: workspace?.title ?? '工作区', windowId: state.workspaces.some((w) => w.id === workspaceId) ? state.selectedWindowId : knownWindowId });
  }
  machine.inbox.markTerminalRead(workspaceId, surfaceId);
  router.navigate('/terminal');
}

/**
 * The tab a terminal was opened from. The tabs navigator's own history goes
 * back to its first route, so the terminal's back button would always land on
 * 工作区, even for a terminal opened from 收件箱 or 来源.
 */
let terminalOrigin = '/';

/** The tabs layout reports each tab the user lands on, except the terminal itself. */
export function rememberTab(pathname: string): void {
  if (pathname !== '/terminal') terminalOrigin = TAB_PATHS.has(pathname) ? pathname : '/';
}
const TAB_PATHS = new Set(['/', '/inbox', '/sources', '/settings']);

/** From the terminal back to the tab it was opened from (工作区 unless it came from another tab). */
export function backToWorkspaces(): void {
  router.navigate(terminalOrigin as '/');
}

/** Always to the workspace list, wherever the terminal came from. */
export function showWorkspaces(): void {
  terminalOrigin = '/';
  router.navigate('/');
}

export async function openRecentSurface(machine: Machine, entry: RecentTerminal): Promise<void> {
  const known = machine.workspaces.getState?.().known?.surfaces[entry.workspaceId];
  if (known?.some(surface => surface.id === entry.surfaceId) || machine.terminalRepository?.knows(entry)) {
    // Navigation is local; refresh and validate in the background instead of
    // making every click wait for surface.list + window.list + workspace.list.
    if (entry.windowId) void machine.workspaces.selectWindow(entry.windowId);
    openSurface(machine, entry.workspaceId, entry.surfaceId);
    return;
  }
  if (!machine.channel.isOpen) throw new Error('连接恢复后可以打开最近访问的终端');
  const intent = machine.session.reserveSelection();
  const surfaces = await listSurfaces(machine.channel, entry.workspaceId);
  if (appStore.getState().machine !== machine || machine.session.selectionVersion !== intent) return;
  if (!surfaces.some((s) => s.id === entry.surfaceId)) {
    if (machine.computer) sessionMemory.forgetTarget(machine.computer.id, entry);
    throw new Error('这个终端已关闭，已从最近访问中移除');
  }
  if (entry.windowId) await machine.workspaces.selectWindow(entry.windowId);
  if (appStore.getState().machine !== machine || machine.session.selectionVersion !== intent) return;
  openSurface(machine, entry.workspaceId, entry.surfaceId);
}

/**
 * A terminal this phone visited on another paired computer: switches to that
 * computer and opens it at once from what the phone remembers, without
 * waiting for the connection (the screen comes from the local cache). Once
 * connected it checks the terminal is still there; if it closed meanwhile,
 * it goes back to the list, forgets it and throws, as `openRecentSurface` does.
 */
export async function openOnComputer(computerId: string, entry: RecentTerminal): Promise<void> {
  if (appStore.getState().machine?.computer?.id !== computerId) {
    // The new connection starts on the terminal's cmux window; its lists are not loaded yet to switch to it.
    if (entry.windowId) sessionMemory.rememberWindow(computerId, entry.windowId);
    // This opens the terminal itself: no restoring the last one on the way.
    await appStore.select(computerId, { stay: true, target: { workspaceId: entry.workspaceId, surfaceId: entry.surfaceId } });
  }
  const machine = appStore.getState().machine;
  if (!machine || machine.computer?.id !== computerId) throw new Error('没能切换到那台电脑');
  if (entry.windowId) void machine.workspaces.selectWindow(entry.windowId).catch(() => {});
  openSurface(machine, entry.workspaceId, entry.surfaceId, entry.windowId);
  if (!(await connected(machine, CHECK_WAIT_MS))) return;
  let closed: boolean;
  try {
    closed = !(await listSurfaces(machine.channel, entry.workspaceId)).some((s) => s.id === entry.surfaceId);
  } catch (error) {
    closed = error instanceof RpcCallError && ['not_found', 'workspace_not_found', 'surface_not_found'].includes(error.code);
  }
  const target = machine.session.getState().target;
  // Only while the person is still on it (or the connection's own check already cleared it).
  const onIt = !target || (target.workspaceId === entry.workspaceId && target.surfaceId === entry.surfaceId);
  if (!closed || appStore.getState().machine !== machine || !onIt) return;
  sessionMemory.forgetTarget(computerId, entry);
  machine.session.setTarget(null);
  showWorkspaces();
  throw new Error('这个终端已关闭，已从最近访问中移除');
}

/** How long `openOnComputer` waits for the connection before leaving the check to it. */
const CHECK_WAIT_MS = 15_000;

/** Resolves true once the machine's connection is open, false after `timeoutMs` or if it is replaced. */
function connected(machine: Machine, timeoutMs: number): Promise<boolean> {
  if (machine.channel.isOpen) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (value: boolean) => { clearTimeout(timer); stop(); resolve(value); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const stop = machine.channel.onStatus((status) => {
      if (appStore.getState().machine !== machine) finish(false);
      else if (status.state === 'open') finish(true);
    });
  });
}

/** A terminal (or a workspace, `surfaceId` null) on a paired computer, as ⌘K, ⌘J and the menu bar point at it. */
export type TerminalPointer = { computerId: string | null; workspaceId: string; surfaceId: string | null; title: string; workspaceTitle: string; windowId: string | null };

/**
 * Opens it: switches to its computer first when it is another one, picks the
 * workspace's first terminal for a workspace, and goes through
 * `openRecentSurface` (its window, a closed terminal's error).
 */
export async function openPointer(pointer: TerminalPointer): Promise<void> {
  if (pointer.computerId && appStore.getState().machine?.computer?.id !== pointer.computerId) await appStore.select(pointer.computerId);
  const machine = appStore.getState().machine;
  if (!machine || (pointer.computerId && machine.computer?.id !== pointer.computerId)) throw new Error('没能切换到那台电脑');
  let surfaceId = pointer.surfaceId;
  if (!surfaceId) {
    const state = machine.workspaces.getState();
    surfaceId = (state.surfaces[pointer.workspaceId] ?? state.known.surfaces[pointer.workspaceId] ?? [])[0]?.id ?? null;
    if (!surfaceId && machine.channel.isOpen) surfaceId = (await listSurfaces(machine.channel, pointer.workspaceId))[0]?.id ?? null;
    if (!surfaceId) throw new Error('这个工作区已经没有终端了');
  }
  await openRecentSurface(machine, { workspaceId: pointer.workspaceId, surfaceId, title: pointer.title, workspaceTitle: pointer.workspaceTitle, windowId: pointer.windowId, at: 0 });
}

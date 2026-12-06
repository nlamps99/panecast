/**
 * The sidebar's own order of workspaces, kept on this device for each
 * computer (`ComputerMemory.order`). cmux moves a workspace to its top
 * whenever a notification arrives; the sidebar does not follow that. Its
 * order changes only when the person drags a workspace, or when a terminal
 * of a workspace finishes a turn: that whole workspace moves to the top.
 * The terminals inside keep the computer's order.
 *
 * The saved list holds ids of every window. A window's own ids are written
 * first whenever its order changes; ids of other windows keep their relative
 * order after them, so each window's list reads the same.
 */
export const ORDER_LIMIT = 500;

type Ordered = { id: string; index: number };

/**
 * `workspaces` in the saved order. Ids it has never seen come after the
 * known ones, in the computer's order: a new workspace starts at the bottom.
 */
export function orderWorkspaces<T extends Ordered>(workspaces: readonly T[], order: readonly string[]): T[] {
  const place = new Map(order.map((id, index) => [id, index]));
  const listed = new Map(workspaces.map((workspace, index) => [workspace.id, index]));
  const rank = (workspace: T) => place.get(workspace.id) ?? Number.POSITIVE_INFINITY;
  return [...workspaces].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    return a.index - b.index || (listed.get(a.id) ?? 0) - (listed.get(b.id) ?? 0);
  });
}

/** The saved order once one window's ids (`ids`) read in this order. */
export function withWindowOrder(order: readonly string[], ids: readonly string[]): string[] {
  const own = [...new Set(ids)];
  const set = new Set(own);
  return [...own, ...order.filter((id) => !set.has(id))].slice(0, ORDER_LIMIT);
}

/** Whether `next` reads differently from `order` (so it is worth saving). */
export function orderChanged(order: readonly string[], next: readonly string[]): boolean {
  return order.length !== next.length || next.some((id, index) => order[index] !== id);
}

/**
 * A terminal of `workspaceId` finished a turn: the workspace goes to the top.
 * `current` is the list of its window as shown, so the others keep their
 * places; without it, only the workspace moves.
 */
export function raiseWorkspace(order: readonly string[], workspaceId: string, current: readonly Ordered[] = []): string[] {
  const shown = orderWorkspaces(current, order).map((workspace) => workspace.id);
  return withWindowOrder(order, [workspaceId, ...shown.filter((id) => id !== workspaceId)]);
}

/** New workspaces of a window are written down at the bottom, so cmux moving them later changes nothing. */
export function adoptWorkspaces(order: readonly string[], current: readonly Ordered[]): string[] {
  const known = new Set(order);
  if (current.every((workspace) => known.has(workspace.id))) return [...order];
  return withWindowOrder(order, orderWorkspaces(current, order).map((workspace) => workspace.id));
}

/**
 * `moved` dropped just before `before` (null: after the last one) in a
 * window's list as shown (`shown`, pinned first). Pinned and other
 * workspaces stay apart: the drop lands inside `moved`'s own group.
 */
export function moveWorkspace(shown: readonly string[], pinned: readonly string[], moved: string, before: string | null): string[] {
  if (before === moved || !shown.includes(moved)) return [...shown];
  const isPinned = (id: string) => pinned.includes(id);
  const rest = shown.filter((id) => id !== moved);
  const group = rest.filter((id) => isPinned(id) === isPinned(moved));
  const others = rest.filter((id) => isPinned(id) !== isPinned(moved));
  // Past the group's end, or onto the other group: the nearest end of its own group.
  const at = before === null || !rest.includes(before) ? group.length
    : isPinned(before) === isPinned(moved) ? group.indexOf(before) : isPinned(before) ? 0 : group.length;
  group.splice(at, 0, moved);
  return isPinned(moved) ? [...group, ...others] : [...others, ...group];
}

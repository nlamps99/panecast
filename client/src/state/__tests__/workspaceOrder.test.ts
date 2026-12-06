import { adoptWorkspaces, moveWorkspace, ORDER_LIMIT, orderWorkspaces, raiseWorkspace, withWindowOrder } from '../workspaceOrder';

const ws = (id: string, index: number) => ({ id, index });
const ids = (list: readonly { id: string }[]) => list.map((w) => w.id);

describe('workspace order', () => {
  // cmux's current order: c moved to its top because a notification arrived.
  const cmux = [ws('c', 0), ws('a', 1), ws('b', 2)];

  it('follows the saved order, not cmux’s; unknown workspaces come last in cmux’s order', () => {
    expect(ids(orderWorkspaces(cmux, ['a', 'b', 'c']))).toEqual(['a', 'b', 'c']);
    expect(ids(orderWorkspaces([...cmux, ws('new', 0)], ['a', 'b', 'c']))).toEqual(['a', 'b', 'c', 'new']);
    expect(ids(orderWorkspaces(cmux, []))).toEqual(['c', 'a', 'b']);
  });

  it('writes down new workspaces at the bottom, once', () => {
    const order = adoptWorkspaces(['a', 'b'], cmux);
    expect(order).toEqual(['a', 'b', 'c']);
    expect(adoptWorkspaces(order, [ws('b', 0), ws('a', 1), ws('c', 2)])).toEqual(order);
    // Ids of another window stay, after this window's.
    expect(adoptWorkspaces(['x', 'a'], [ws('a', 0), ws('b', 1)])).toEqual(['a', 'b', 'x']);
  });

  it('a finished turn moves only its workspace to the top', () => {
    expect(raiseWorkspace(['a', 'b', 'c'], 'c', cmux)).toEqual(['c', 'a', 'b']);
    expect(raiseWorkspace(['a', 'b', 'c'], 'b', cmux)).toEqual(['b', 'a', 'c']);
    // Before the window was ever written down: the others keep cmux's order after it.
    expect(raiseWorkspace([], 'b', cmux)).toEqual(['b', 'c', 'a']);
    // Another window's workspace (not in the list on screen): it goes first, the rest keep their order.
    expect(raiseWorkspace(['a', 'b'], 'z', [ws('a', 0), ws('b', 1)])).toEqual(['z', 'a', 'b']);
  });

  it('keeps other windows’ ids in their order and stays bounded', () => {
    expect(withWindowOrder(['x', 'a', 'y', 'b'], ['b', 'a'])).toEqual(['b', 'a', 'x', 'y']);
    const many = Array.from({ length: ORDER_LIMIT + 20 }, (_, i) => `old${i}`);
    const next = withWindowOrder(many, ['a', 'b']);
    expect(next).toHaveLength(ORDER_LIMIT);
    expect(next.slice(0, 2)).toEqual(['a', 'b']);
  });

  it('a drop puts the workspace before the one under the pointer, within its group', () => {
    const shown = ['p1', 'p2', 'a', 'b', 'c'], pinned = ['p1', 'p2'];
    expect(moveWorkspace(shown, pinned, 'c', 'a')).toEqual(['p1', 'p2', 'c', 'a', 'b']);
    expect(moveWorkspace(shown, pinned, 'a', null)).toEqual(['p1', 'p2', 'b', 'c', 'a']);
    expect(moveWorkspace(shown, pinned, 'a', 'b')).toEqual(shown);
    expect(moveWorkspace(shown, pinned, 'b', 'b')).toEqual(shown);
    expect(moveWorkspace(shown, pinned, 'p2', 'p1')).toEqual(['p2', 'p1', 'a', 'b', 'c']);
    // Onto the other group: the nearest end of its own.
    expect(moveWorkspace(shown, pinned, 'c', 'p1')).toEqual(['p1', 'p2', 'c', 'a', 'b']);
    expect(moveWorkspace(shown, pinned, 'p1', 'b')).toEqual(['p2', 'p1', 'a', 'b', 'c']);
  });
});

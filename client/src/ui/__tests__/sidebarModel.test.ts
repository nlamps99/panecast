import { menuPosition } from '../ContextMenu';
import { groupWorkspaceSections, sidebarEmptyText, sidebarWorkspaces } from '../sidebarModel';

const workspace = (id: string, index: number, title = id) => ({ id, title, index, selected: false });

describe('sidebar order', () => {
  const workspaces = [workspace('c', 2), workspace('a', 0), workspace('b', 1, 'api server')];
  const surfaces = { a: [{ id: 's1', title: 'vim', index: 0, focused: false, type: 'terminal' }] };

  it('keeps the computer’s order until the sidebar has its own, pinned workspaces first', () => {
    expect(sidebarWorkspaces(workspaces, surfaces, []).map((w) => w.id)).toEqual(['a', 'b', 'c']);
    expect(sidebarWorkspaces(workspaces, surfaces, ['c']).map((w) => w.id)).toEqual(['c', 'a', 'b']);
    expect(sidebarWorkspaces(workspaces, surfaces, ['c', 'b']).map((w) => w.id)).toEqual(['b', 'c', 'a']);
  });

  it('follows the sidebar’s own order, among pinned ones too', () => {
    expect(sidebarWorkspaces(workspaces, surfaces, [], ['c', 'a', 'b']).map((w) => w.id)).toEqual(['c', 'a', 'b']);
    expect(sidebarWorkspaces(workspaces, surfaces, ['b'], ['c', 'a', 'b']).map((w) => w.id)).toEqual(['b', 'c', 'a']);
    expect(sidebarWorkspaces(workspaces, surfaces, ['a', 'c'], ['c', 'a', 'b']).map((w) => w.id)).toEqual(['c', 'a', 'b']);
  });

  it('filters by workspace or terminal title without reordering', () => {
    expect(sidebarWorkspaces(workspaces, surfaces, ['c'], [], ' VIM ').map((w) => w.id)).toEqual(['a']);
    expect(sidebarWorkspaces(workspaces, surfaces, [], [], 'server').map((w) => w.id)).toEqual(['b']);
  });

  it('falls back to the listed order when indexes tie', () => {
    expect(sidebarWorkspaces([workspace('y', 0), workspace('x', 0)], {}, []).map((w) => w.id)).toEqual(['y', 'x']);
  });
});

describe('sidebar empty text', () => {
  it('says loading or not connected rather than "no match" when nothing is listed yet', () => {
    expect(sidebarEmptyText({ status: { state: 'open' }, loaded: false, total: 0, shown: 0 })).toBe('正在加载…');
    expect(sidebarEmptyText({ status: { state: 'connecting', attempt: 0 }, loaded: false, total: 0, shown: 0 })).toBe('正在加载…');
    expect(sidebarEmptyText({ status: { state: 'connecting', attempt: 2 }, loaded: false, total: 0, shown: 0 })).toBe('未连接');
    expect(sidebarEmptyText({ status: { state: 'waiting', attempt: 1, retryAt: 0, reason: 'relay_offline' }, loaded: true, total: 0, shown: 0 })).toBe('未连接');
    expect(sidebarEmptyText({ status: { state: 'idle' }, loaded: false, total: 0, shown: 0 })).toBe('未连接');
    expect(sidebarEmptyText({ status: { state: 'open' }, loaded: true, total: 0, shown: 0 })).toBe('没有工作区');
  });

  it('says "no match" only for a filter that hides every workspace', () => {
    expect(sidebarEmptyText({ status: { state: 'open' }, loaded: true, total: 3, shown: 0 })).toBe('没有匹配的工作区');
    expect(sidebarEmptyText({ status: { state: 'idle' }, loaded: true, total: 3, shown: 0 })).toBe('没有匹配的工作区');
    expect(sidebarEmptyText({ status: { state: 'open' }, loaded: true, total: 3, shown: 1 })).toBeNull();
  });
});

describe('context menu placement', () => {
  const items = [{ label: '重命名…', onPress() {} }, 'separator' as const, { label: '关闭工作区…', onPress() {} }];
  it('opens at the pointer and stays inside the window', () => {
    expect(menuPosition({ x: 100, y: 120 }, items, { width: 1200, height: 800 })).toEqual({ left: 100, top: 120 });
    // 200 wide; 4 + 28 + 9 + 28 + 4 = 73 tall; 8 from the edges.
    expect(menuPosition({ x: 1150, y: 790 }, items, { width: 1200, height: 800 })).toEqual({ left: 992, top: 719 });
    expect(menuPosition({ x: -5, y: -5 }, items, { width: 1200, height: 800 })).toEqual({ left: 8, top: 8 });
  });
});

describe('cmux 2.0 workspace group sections', () => {
  it('keeps pinned workspaces ungrouped at top, folds collapsed groups, and auto-expands when searching', () => {
    const list = [
      { id: 'pin1', title: '置顶工作区', index: 0, selected: false, groupId: 'g1', groupTitle: '前端组', groupCollapsed: true },
      { id: 'w1', title: '首页重构', index: 1, selected: true, groupId: 'g1', groupTitle: '前端组', groupColor: 'cyan', groupCollapsed: true },
      { id: 'w2', title: '组件库', index: 2, selected: false, groupId: 'g1', groupTitle: '前端组', groupColor: 'cyan', groupCollapsed: true },
      { id: 'loose', title: '独立脚本', index: 3, selected: false },
    ];
    const folded = groupWorkspaceSections(list, ['pin1'], {}, false);
    expect(folded).toHaveLength(3);
    expect(folded[0]).toMatchObject({ kind: 'ungrouped', workspaces: [list[0]] });
    expect(folded[1]).toMatchObject({ kind: 'group', groupId: 'g1', title: '前端组', collapsed: true, totalCount: 2, workspaces: [] });
    expect(folded[2]).toMatchObject({ kind: 'ungrouped', workspaces: [list[3]] });

    const manualOpen = groupWorkspaceSections(list, ['pin1'], { g1: false }, false);
    expect(manualOpen[1]).toMatchObject({ kind: 'group', collapsed: false, totalCount: 2, workspaces: [list[1], list[2]] });

    const whileFiltering = groupWorkspaceSections(list, ['pin1'], {}, true);
    expect(whileFiltering[1]).toMatchObject({ kind: 'group', collapsed: false, workspaces: [list[1], list[2]] });
  });
});

import { act, type ReactNode } from 'react';
import { RpcCallError } from '../../protocol/connection';
import type { RpcChannel } from '../../session/terminalSession';
import { WorkspaceStore } from '../../session/workspaceStore';
import type { InboxWatch } from '../../state/appStore';
import type { StoredComputer } from '../../state/computers';
import { OtherComputerSection } from '../ComputerSection';

// Another computer's section in the desktop sidebar: its workspaces' right-click menu acts on that computer.
const mockDialog = jest.fn();
const mockSetPinned = jest.fn();
type MockProps = { children?: ReactNode | ((state: object) => ReactNode); onPress?: () => void; disabled?: boolean; accessibilityLabel?: string; accessibilityRole?: string; onContextMenu?: unknown; visible?: boolean };
jest.mock('react-native', () => {
  const React = jest.requireActual('react') as typeof import('react');
  const render = (children: MockProps['children']) => (typeof children === 'function' ? children({ pressed: false, hovered: false }) : children) as ReactNode;
  const View = ({ children, onContextMenu, accessibilityRole }: MockProps) => React.createElement('div', { onContextMenu, role: accessibilityRole }, render(children));
  const Pressable = ({ children, onPress, disabled, accessibilityLabel, accessibilityRole, onContextMenu }: MockProps) =>
    React.createElement('button', { onClick: onPress, disabled, 'aria-label': accessibilityLabel, role: accessibilityRole, onContextMenu }, render(children));
  const Modal = ({ children, visible }: MockProps) => visible ? React.createElement('div', { role: 'dialog' }, render(children)) : null;
  return { View, Text: View, Pressable, Modal, Platform: { OS: 'web' }, Alert: {},
    useWindowDimensions: () => ({ width: 1200, height: 800 }), StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1, absoluteFill: {} } };
});
jest.mock('../../platform/desktop', () => ({ desktopBridge: () => ({ version: 1, dialog: mockDialog }), desktopOnWindows: () => false }));
jest.mock('../../state/hooks', () => ({ useConnectionStatus: () => ({ state: 'open' }) }));
jest.mock('../../state/appStore', () => ({ appStore: { getState: () => ({ computers: { computers: [] } }), select: jest.fn() } }));
jest.mock('../../state/navigation', () => ({ openOnComputer: jest.fn() }));
jest.mock('../../state/prefs', () => ({ usePrefs: () => ({ desktopFoldedComputers: [] }), setPrefs: jest.fn() }));
jest.mock('../../state/sessionMemory', () => ({ useSessionMemory: () => ({ pinned: [], order: [] }), sessionMemory: { setPinned: (...args: unknown[]) => mockSetPinned(...args) } }));
jest.mock('../TerminalActivityBadge', () => ({ TerminalActivityBadge: () => null, attentionText: () => '' }));
jest.mock('../NameDialog', () => {
  const React = jest.requireActual('react') as typeof import('react');
  return { NameDialog: ({ visible, title, message, initialValue, onSubmit }: { visible: boolean; title: string; message?: string; initialValue?: string; onSubmit: (name: string) => void }) =>
    visible ? React.createElement('section', { 'aria-label': title, 'data-initial': initialValue, 'data-message': message }, React.createElement('button', { onClick: () => onSubmit('新名字') }, '确定')) : null };
});

let dom: { window: Window & typeof globalThis };
let container: HTMLDivElement;
let root: { render(children: ReactNode): void; unmount(): void };
let store: WorkspaceStore;
const calls: { method: string; params?: Record<string, unknown> }[] = [];
let failRename: RpcCallError | null = null;
beforeAll(() => {
  const { JSDOM } = jest.requireActual('jsdom');
  dom = new JSDOM('<!doctype html><html><body></body></html>');
  for (const key of ['window', 'document', 'navigator', 'HTMLElement']) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: (dom.window as unknown as Record<string, unknown>)[key] });
});
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks(); calls.length = 0; failRename = null; mockDialog.mockResolvedValue(1);
  container = document.createElement('div'); document.body.appendChild(container);
  root = jest.requireActual('react-dom/client').createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); store.dispose(); container.remove(); });
afterAll(() => dom.window.close());

async function mount() {
  const titles: Record<string, string> = { w1: 'first', w2: 'second' };
  const channel: RpcChannel = { isOpen: true, onPush: () => () => {}, onStatus: () => () => {}, async call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    calls.push({ method, params });
    if (method === 'workspace.list') return { workspaces: Object.entries(titles).map(([id, title], index) => ({ id, title, index })) } as T;
    if (method === 'surface.list') return { surfaces: [{ id: `${String(params?.workspace_id)}-s`, title: 'shell', index: 0, type: 'terminal' }] } as T;
    if (method === 'workspace.rename') { if (failRename) throw failRename; titles[String(params?.workspace_id)] = String(params?.title); }
    return {} as T;
  } };
  store = new WorkspaceStore(channel);
  await store.refresh();
  // Stable snapshots, as the real stores give.
  const inbox = { items: [] }, activity = {};
  const watch = { computer: {} as StoredComputer, channel, inbox: { getState: () => inbox, subscribe: () => () => {} },
    activity: { getState: () => activity, subscribe: () => () => {} }, workspaces: store } as unknown as InboxWatch;
  const computer = { id: 'air', name: 'MacBook Air' } as StoredComputer;
  await act(async () => root.render(<OtherComputerSection computer={computer} watch={watch} query="" onError={() => {}} />));
}
/** A workspace's name; a right click on it reaches its row. */
const workspaceRow = (title: string) => [...container.querySelectorAll('div')].find((element) => !element.firstElementChild && element.textContent === title)!;
const rightClick = async (element: Element) => act(async () => { element.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 50 })); });
const menuItems = () => [...container.querySelectorAll('[role="dialog"] button[role="menuitem"]')].map((item) => item.getAttribute('aria-label'));
const choose = async (label: string) => act(async () => (container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement).click());

it('renames another computer\'s workspace on that computer and shows the new name', async () => {
  await mount();
  await rightClick(workspaceRow('first'));
  expect(menuItems()).toEqual(['重命名…', '置顶', '关闭工作区…']);
  await choose('重命名…');
  const dialog = container.querySelector('section[aria-label="重命名工作区"]')!;
  expect(dialog.getAttribute('data-initial')).toBe('first');
  expect(dialog.getAttribute('data-message')).toContain('MacBook Air');
  await act(async () => (dialog.querySelector('button') as HTMLButtonElement).click());
  expect(calls).toContainEqual({ method: 'workspace.rename', params: { workspace_id: 'w1', title: '新名字' } });
  expect(store.getState().workspaces.map((w) => w.title)).toEqual(['新名字', 'second']);
  expect(container.textContent).toContain('新名字');
});

it('pins and closes another computer\'s workspace from the same menu', async () => {
  await mount();
  await rightClick(workspaceRow('second'));
  await choose('置顶');
  expect(mockSetPinned).toHaveBeenCalledWith('air', 'w2', true);
  await rightClick(workspaceRow('second'));
  await choose('关闭工作区…');
  expect(mockDialog).toHaveBeenCalledWith(expect.objectContaining({ title: '关闭「second」？' }));
  expect(calls).toContainEqual({ method: 'workspace.close', params: { workspace_id: 'w2' } });
});

it('says why a rename failed', async () => {
  await mount();
  failRename = new RpcCallError('not_found', '找不到工作区');
  await rightClick(workspaceRow('first'));
  await choose('重命名…');
  await act(async () => (container.querySelector('section[aria-label="重命名工作区"] button') as HTMLButtonElement).click());
  expect(container.textContent).toContain('重命名失败');
});

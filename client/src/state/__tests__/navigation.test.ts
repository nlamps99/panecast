import { TerminalSession, type RpcChannel } from '../../session/terminalSession';
import type { Machine } from '../appStore';

let mockMachine: Machine;
jest.mock('expo-router', () => ({ router: { navigate: jest.fn() } }));
jest.mock('../appStore', () => ({ appStore: { getState: () => ({ machine: mockMachine }) } }));
jest.mock('../../session/surfaces', () => ({ listSurfaces: jest.fn() }));
// eslint-disable-next-line import/first
import { listSurfaces } from '../../session/surfaces';
// eslint-disable-next-line import/first
import { backToWorkspaces, openOnComputer, openRecentSurface, openSurface, rememberTab, showWorkspaces } from '../navigation';
// eslint-disable-next-line import/first
import { router } from 'expo-router';

function deferred() { let resolve!: (items: Awaited<ReturnType<typeof listSurfaces>>) => void; const promise = new Promise<Awaited<ReturnType<typeof listSurfaces>>>((done) => { resolve = done; }); return { resolve, promise }; }
const entry = (id: string) => ({ workspaceId: 'w', surfaceId: id, title: id, workspaceTitle: 'w', windowId: null, at: 0 });
const surface = (id: string) => ({ id, title: id, type: 'terminal', index: 0, focused: false });
beforeEach(() => {
  jest.clearAllMocks();
  const channel: RpcChannel = { isOpen: true, call: async <T>() => ({} as T), onPush: () => () => {}, onStatus: () => () => {} };
  mockMachine = { mode: 'demo', computer: null, channel, session: new TerminalSession(channel), workspaces: { selectWindow: async () => {} }, inbox: { markTerminalRead: () => {} } } as unknown as Machine;
});
afterEach(() => mockMachine.session.dispose());
it('the newer recent click wins even if the earlier lookup resolves first', async () => {
  const a = deferred(), b = deferred();
  jest.mocked(listSurfaces).mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const first = openRecentSurface(mockMachine, entry('a')), second = openRecentSurface(mockMachine, entry('b'));
  a.resolve([surface('a')]); await first;
  expect(mockMachine.session.getState().target).toBeNull();
  b.resolve([surface('b')]); await second;
  expect(mockMachine.session.getState().target?.surfaceId).toBe('b');
});
it('a pending recent lookup cannot override a later direct terminal selection', async () => {
  const pending = deferred(); jest.mocked(listSurfaces).mockReturnValueOnce(pending.promise);
  const first = openRecentSurface(mockMachine, entry('a'));
  openSurface(mockMachine, 'w', 'b');
  pending.resolve([surface('a')]); await first;
  expect(mockMachine.session.getState().target?.surfaceId).toBe('b');
});

it('the terminal goes back to the tab that opened it', () => {
  rememberTab('/inbox');
  rememberTab('/terminal');
  backToWorkspaces();
  expect(router.navigate).toHaveBeenLastCalledWith('/inbox');
  rememberTab('/sources');
  backToWorkspaces();
  expect(router.navigate).toHaveBeenLastCalledWith('/sources');
  rememberTab('/somewhere-else');
  backToWorkspaces();
  expect(router.navigate).toHaveBeenLastCalledWith('/');
});
it('showWorkspaces always lands on the list and resets the origin', () => {
  rememberTab('/inbox');
  showWorkspaces();
  expect(router.navigate).toHaveBeenLastCalledWith('/');
  backToWorkspaces();
  expect(router.navigate).toHaveBeenLastCalledWith('/');
});

describe('openOnComputer', () => {
  const lists = { workspaces: [], surfaces: {}, known: { workspaces: {}, surfaces: {} }, selectedWindowId: null };
  beforeEach(() => {
    mockMachine = { ...mockMachine, mode: 'relay', computer: { id: 'c2' }, workspaces: { selectWindow: async () => {}, getState: () => lists } } as unknown as Machine;
  });

  it('opens the terminal at once and keeps it when the computer still has it', async () => {
    jest.mocked(listSurfaces).mockResolvedValueOnce([surface('a')]);
    await openOnComputer('c2', entry('a'));
    expect(mockMachine.session.getState().target).toEqual({ workspaceId: 'w', surfaceId: 'a' });
    expect(router.navigate).toHaveBeenLastCalledWith('/terminal');
  });

  it('goes back to the list and says so when the terminal has closed', async () => {
    jest.mocked(listSurfaces).mockResolvedValueOnce([surface('b')]);
    await expect(openOnComputer('c2', entry('a'))).rejects.toThrow('这个终端已关闭');
    expect(mockMachine.session.getState().target).toBeNull();
    expect(router.navigate).toHaveBeenLastCalledWith('/');
  });

  it('leaves the person alone if they moved to another terminal meanwhile', async () => {
    const pending = deferred(); jest.mocked(listSurfaces).mockReturnValueOnce(pending.promise);
    const opening = openOnComputer('c2', entry('a'));
    await Promise.resolve();
    openSurface(mockMachine, 'w', 'b');
    pending.resolve([]);
    await opening;
    expect(mockMachine.session.getState().target?.surfaceId).toBe('b');
  });
});

import { AttentionStore } from '../attention';
import { sessionMemory } from '../sessionMemory';

class Box<T> {
  private listeners = new Set<() => void>();
  constructor(public state: T, private extra: Record<string, unknown> = {}) { Object.assign(this, extra); }
  getState = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  set(state: T) { this.state = state; for (const listener of this.listeners) listener(); }
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const item = (id: string, workspaceId: string, surfaceId: string, extra = {}) => ({ id, workspaceId, surfaceId, title: '对话已完成', subtitle: null, body: '', at: 1, read: false, needsInput: false, ...extra });

it('gathers every computer’s questions, results and running terminals, and the terminals ⌘K can open', async () => {
  await sessionMemory.load();
  const inbox = new Box({ items: [item('r', 'w1', 's1')] });
  const activity = new Box({});
  const workspaceState = { workspaces: [{ id: 'w1', title: '前端', index: 0, selected: true }], surfaces: { w1: [{ id: 's1', title: 'claude', index: 0, focused: true, type: 'terminal' }, { id: 's2', title: 'zsh', index: 1, focused: false, type: 'terminal' }] },
    selectedWindowId: 'win', known: { workspaces: {}, surfaces: {} } };
  const workspaces = new Box(workspaceState, { activityTargets: () => [{ workspaceId: 'w1', surfaceId: 's1', title: 'claude', workspaceTitle: '前端', windowId: 'win' }, { workspaceId: 'w1', surfaceId: 's2', title: 'zsh', workspaceTitle: '前端', windowId: 'win' }] });
  const airInbox = new Box({ items: [item('q', 'x1', 'y1', { needsInput: true, subtitle: '论文 · claude' })] });
  const airActivity = new Box({});
  const app = new Box({ machine: { computer: { id: 'pro' }, inbox, activity, workspaces }, computers: { computers: [{ id: 'pro', name: 'MacBook Pro' }, { id: 'air', name: 'MacBook Air' }] } },
    { watchedInboxes: () => [{ computer: { id: 'air', name: 'MacBook Air' }, inbox: airInbox, activity: airActivity }] });
  const store = new AttentionStore(app as never);
  expect(store.getState().rows.map((r) => [r.computerName, r.kind, r.workspaceTitle, r.title])).toEqual([
    ['MacBook Air', 'question', '论文', 'claude'], ['MacBook Pro', 'result', '前端', 'claude'],
  ]);
  expect(store.getState().terminals.map((t) => t.title)).toEqual(['claude', 'zsh']);
  const listener = jest.fn();
  store.subscribe(listener);
  activity.set({ [JSON.stringify(['w1', 's2'])]: { status: 'running', at: 9 } });
  await flush();
  expect(listener).toHaveBeenCalledTimes(1);
  expect(store.getState().rows.map((r) => r.kind)).toEqual(['question', 'result', 'running']);
  // Nothing new: no notification.
  inbox.set({ items: [item('r', 'w1', 's1')] });
  await flush();
  expect(listener).toHaveBeenCalledTimes(1);
  inbox.set({ items: [item('r', 'w1', 's1', { read: true })] });
  await flush();
  expect(store.getState().rows.map((r) => r.kind)).toEqual(['question', 'running']);
  store.dispose();
});

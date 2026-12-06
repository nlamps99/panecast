jest.mock('../../state/navigation', () => ({ openPointer: jest.fn() }));
jest.mock('../../state/appStore', () => ({ appStore: { getState: () => ({ machine: null }) } }));
// eslint-disable-next-line import/first
import { quickOpenRows } from '../QuickOpen';

const terminal = (surfaceId: string, workspaceId = 'w1', computerId: string | null = 'mac') => ({ computerId, computerName: 'Pro', workspaceId, surfaceId, title: `终端 ${surfaceId}`, workspaceTitle: `项目 ${workspaceId}`, windowId: null });

describe('quick open list', () => {
  it('puts what wants the person first, each terminal once, and the one on screen last', () => {
    const question = { ...terminal('s2'), key: 'q', kind: 'question' as const, at: 1, itemIds: [] };
    const workspaceOnly = { ...terminal('x', 'w9'), surfaceId: null, key: 'w', kind: 'result' as const, at: 1, itemIds: [] };
    const rows = quickOpenRows([question, workspaceOnly], [terminal('s1'), terminal('s2'), terminal('s3')], { computerId: 'mac', workspaceId: 'w1', surfaceId: 's1' });
    expect(rows.map((r) => [r.title, r.workspaceTitle, r.kind ?? null])).toEqual([
      ['终端 s2', '项目 w1', 'question'], ['项目 w9', '整个工作区', 'result'], ['终端 s3', '项目 w1', null], ['终端 s1', '项目 w1', null],
    ]);
  });
});

import { attentionCounts, attentionEntries, attentionMarks, attentionTitle, matchTerminals, nextAttention, terminalKey } from '../attention';
import type { InboxItem } from '../inboxStore';
import { activityKey } from '../terminalActivity';

const item = (id: string, patch: Partial<InboxItem>): InboxItem => ({ id, workspaceId: 'w1', surfaceId: 's1', title: '对话已完成', subtitle: null, body: '', at: 1, read: false, needsInput: false, ...patch });
const terminals = [
  { workspaceId: 'w1', surfaceId: 's1', title: 'claude', workspaceTitle: '前端', windowId: 'win' },
  { workspaceId: 'w1', surfaceId: 's2', title: 'codex', workspaceTitle: '前端', windowId: 'win' },
  { workspaceId: 'w2', surfaceId: 's3', title: 'build', workspaceTitle: '后端', windowId: 'win' },
];
const running = (workspaceId: string, surfaceId: string, at = 5) => ({ [activityKey({ workspaceId, surfaceId })]: { status: 'running' as const, at } });

describe('attention', () => {
  it('an unread finished turn is a new result, named from the lists', () => {
    const [entry] = attentionEntries({ computerId: 'mac', items: [item('a', { at: 10 })], activity: {}, terminals });
    expect(entry).toMatchObject({ kind: 'result', workspaceId: 'w1', surfaceId: 's1', title: 'claude', workspaceTitle: '前端', windowId: 'win', itemIds: ['a'] });
  });

  it('read results and questions, resolved and snoozed questions and items without a workspace are not', () => {
    const items = [item('a', { read: true }), item('b', { needsInput: true, resolvedAt: 5 }), item('c', { needsInput: true, snoozedUntil: 2000 }), item('d', { workspaceId: null }),
      item('e', { needsInput: true, read: true })];
    expect(attentionEntries({ computerId: 'mac', items, activity: {}, terminals, now: 1000 })).toEqual([]);
  });

  it('a question outranks a running turn, which outranks an old result', () => {
    const entries = attentionEntries({ computerId: 'mac', terminals, now: 0,
      items: [item('r1', { surfaceId: 's1' }), item('r2', { surfaceId: 's2' }), item('q', { surfaceId: 's2', needsInput: true })],
      activity: { ...running('w1', 's1'), ...running('w1', 's2') } });
    expect(entries.map((e) => [e.surfaceId, e.kind])).toEqual([['s2', 'question'], ['s1', 'running']]);
  });

  it('a notification naming only its workspace marks the workspace, with its own words for names it does not know', () => {
    const entries = attentionEntries({ computerId: 'mac', terminals: [], activity: {}, items: [item('w', { workspaceId: 'w9', surfaceId: null, subtitle: '新项目 · zsh' })] });
    expect(entries[0]).toMatchObject({ surfaceId: null, title: '工作区', workspaceTitle: '新项目' });
    const marks = attentionMarks(entries);
    expect(marks.workspaces.get('w9')).toBe('result');
    expect(attentionMarks(attentionEntries({ computerId: 'mac', terminals, activity: {}, items: [item('a', {})] })).terminals.get(terminalKey('w1', 's1'))).toBe('result');
  });

  it('⌘J takes the longest-waiting question, then the oldest new result, never the terminal on screen', () => {
    const entries = attentionEntries({ computerId: 'mac', terminals, activity: running('w2', 's3'),
      items: [item('new', { surfaceId: 's1', at: 30 }), item('old', { surfaceId: 's2', at: 10 }), item('q', { workspaceId: 'w2', surfaceId: 's3', needsInput: true, at: 50 })] });
    expect(nextAttention(entries)?.itemIds).toEqual(['q']);
    expect(nextAttention(entries, { computerId: 'mac', workspaceId: 'w2', surfaceId: 's3' })?.itemIds).toEqual(['old']);
    expect(nextAttention(entries.filter((e) => e.kind === 'running'))).toBeNull();
  });

  it('counts for the menu bar show only what is there', () => {
    const entries = attentionEntries({ computerId: 'mac', terminals, activity: { ...running('w2', 's3') }, items: [item('a', {}), item('q', { surfaceId: 's2', needsInput: true })] });
    expect(attentionTitle(attentionCounts(entries))).toBe('▶1 ●1 ?1');
    expect(attentionTitle(attentionCounts([]))).toBe('');
  });

  it('⌘K matches every word in the terminal’s or workspace’s name, names starting with it first', () => {
    const rows = [{ title: 'zsh', workspaceTitle: '前端 build' }, { title: 'build', workspaceTitle: '后端' }, { title: 'claude', workspaceTitle: '前端' }];
    expect(matchTerminals(rows, 'build').map((r) => r.title)).toEqual(['build', 'zsh']);
    expect(matchTerminals(rows, '前端 cla').map((r) => r.title)).toEqual(['claude']);
    expect(matchTerminals(rows, '  ')).toEqual(rows);
  });
});

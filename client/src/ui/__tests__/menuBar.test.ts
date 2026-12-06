jest.mock('../../state/navigation', () => ({ openPointer: jest.fn() }));
// eslint-disable-next-line import/first
import { trayModel } from '../menuBar';
// eslint-disable-next-line import/first
import type { AttentionRow } from '../../state/attention';

const row = (n: number, kind: AttentionRow['kind'], computerId = 'mac', computerName = 'MacBook Pro'): AttentionRow => ({
  key: `${computerId}${n}`, kind, computerId, computerName, workspaceId: `w${n}`, surfaceId: `s${n}`, title: `终端 ${n}`, workspaceTitle: `项目 ${n}`, windowId: null, at: n, itemIds: [],
});

describe('menu bar status', () => {
  it('counts beside the icon and one section per kind, each item opening its row', () => {
    const rows = [row(1, 'question'), row(2, 'result'), row(3, 'running'), row(4, 'running')];
    const { model, targets } = trayModel(rows);
    expect(model.title).toBe('▶2 ●1 ?1');
    expect(model.sections.map((s) => [s.label, s.items.map((i) => i.text)])).toEqual([
      ['等你回答（1）', ['项目 1 · 终端 1']], ['有新结果（1）', ['项目 2 · 终端 2']], ['正在运行（2）', ['项目 3 · 终端 3', '项目 4 · 终端 4']],
    ]);
    expect(targets.get(model.sections[1].items[0].id)).toBe(rows[1]);
  });

  it('names the computer when several have something, and cuts long sections short', () => {
    const rows = [...Array.from({ length: 10 }, (_, i) => row(i, 'result')), row(20, 'question', 'air', 'MacBook Air')];
    const { model } = trayModel(rows);
    expect(model.sections[0].items[0].text).toBe('MacBook Air：项目 20 · 终端 20');
    expect(model.sections[1].items).toHaveLength(8);
    expect(model.sections[1].more).toBe('还有 2 个…');
  });

  it('shows the icon alone when nothing runs or waits', () => {
    expect(trayModel([]).model).toMatchObject({ title: '', sections: [{ items: [] }, { items: [] }, { items: [] }] });
  });
});

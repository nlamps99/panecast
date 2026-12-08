import { cellOfOffset, offsetOfCell, selectedCells } from '../terminalMouseSelect';
import { rowText } from '../../ui/terminalPaths';
import { layoutRow } from '../../terminal/layout';

const line = (plain: string, rowFromBottom = 0, segmentFromBottom = 0) => ({ plain, rowFromBottom, segmentFromBottom });

describe('desktop mouse selection', () => {
  it('maps the page text\'s characters to cells and back, wide characters included', () => {
    const l = line('ab中文cd');
    expect([0, 1, 2, 3, 4, 5, 6].map((offset) => cellOfOffset(l, offset))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(offsetOfCell(l, 4)).toBe(4);
  });

  it('covers a line partly, wholly or not at all', () => {
    const selection = { start: { row: 3, segment: 0, cell: 2 }, end: { row: 1, segment: 0, cell: 4 } };
    expect(selectedCells(line('alpha line', 3), selection)).toEqual([2, 10]);
    expect(selectedCells(line('bravo', 2), selection)).toEqual([0, 5]);
    expect(selectedCells(line('charlie', 1), selection)).toEqual([0, 4]);
    expect(selectedCells(line('delta', 0), selection)).toBeNull();
  });
});

describe('a wrapped row put back together', () => {
  it('drops the continuation\'s indent and puts back the spaces the wrap left out', () => {
    expect(rowText([{ text: '⏺ 已写入 /a/very/lo', indent: 0, gap: false }, { text: '  ng/path.html done', indent: 2, gap: false }], 1, 4))
      .toEqual({ text: '⏺ 已写入 /a/very/long/path.html done', at: 18 });
    expect(rowText([{ text: 'see the', indent: 0, gap: false }, { text: 'file', indent: 0, gap: true }], 1, 1)).toEqual({ text: 'see the file', at: 9 });
  });

  it('puts every wrapped row back as it was, whatever the width', () => {
    const rows = ['  ⏺ 已写入 /Users/me/项目/很长的文件夹/第一篇_四个人.html ，请查看', 'see the file   at /tmp/a/b/c/d.txt and more words here', `x/${'y'.repeat(30)} tail`];
    for (const row of rows) {
      for (const width of [8, 12, 17, 23, 40]) {
        const lines = layoutRow(row, width);
        const pieces = lines.map((l) => ({ text: l.plain, indent: l.indent ?? 0, gap: l.gap === true }));
        // Spaces a wrap left out come back as one: paths, which have none, come back exactly.
        expect(rowText(pieces, 0, 0).text.replace(/ +/g, ' ').trim()).toBe(row.replace(/ +/g, ' ').trim());
      }
    }
  });
});

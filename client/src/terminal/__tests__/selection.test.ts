import { LayoutCache } from '../layout';
import { positionedLines } from '../../session/readingPosition';
import {
  boundaryAtColumn, cellAtColumn, cellTexts, cellWidths, drawnWidths, orderedSelection, selectionText, wordAt,
  type SelectionPoint,
} from '../selection';

const lay = (rows: string[], columns: number, wrap = true) => positionedLines(rows, columns, new LayoutCache(), wrap);
const point = (row: number, segment: number, cell: number): SelectionPoint => ({ row, segment, cell });

describe('terminal selection', () => {
  it('splits text into cells and measures wide ones', () => {
    expect(cellTexts('a中é👍🏽')).toEqual(['a', '中', 'é', '👍🏽']);
    expect(cellWidths(['a', '中', 'b'])).toEqual([1, 2, 1]);
    // Column 1.5 is inside the wide cell; its nearest boundary is after it.
    expect(cellAtColumn([1, 2, 1], 1.5)).toBe(1);
    expect(boundaryAtColumn([1, 2, 1], 2.4)).toBe(2);
    expect(cellAtColumn([1, 2, 1], 9)).toBe(3);
    // Phones draw Chinese one em wide, not two monospace cells.
    expect(drawnWidths(['a', '中'], 10, 0.6)).toEqual([6, 10]);
  });

  it('selects the word, path or Chinese run under a long press', () => {
    const [line] = lay(['$ cat ~/src/app.ts: done. 你好世界，再见'], 80);
    const word = (cell: number) => { const range = wordAt(line, cell); return range ? line.plain.slice(range[0], range[1]) : null; };
    expect(word(3)).toBe('cat');
    expect(word(8)).toBe('~/src/app.ts');
    expect(word(22)).toBe('done');
    expect(Array.from(line.plain).slice(...wordAt(line, 26)!).join('')).toBe('你好世界');
    // Blank space selects the line's text.
    expect(wordAt(line, 200)).toEqual([0, Array.from(line.plain).length]);
    expect(wordAt({ spans: [], plain: '' }, 0)).toBeNull();
  });

  it('keeps box borders out of a word', () => {
    const [line] = lay(['│ hello │'], 80);
    expect(wordAt(line, 0)).toEqual([0, 1]);
    expect(wordAt(line, 3)).toEqual([2, 7]);
  });

  it('orders points and copies across rows', () => {
    const lines = lay(['first row', 'second row', 'third row'], 80);
    const selection = orderedSelection(point(0, 0, 3), point(2, 0, 6));
    expect(selection.start).toEqual(point(2, 0, 6));
    expect(selectionText(lines, ['first row', 'second row', 'third row'], selection)).toBe('row\nsecond row\nthi');
  });

  it('copies a wrapped row as one line, without continuation indentation', () => {
    const row = '  ⎿  the quick brown fox jumps over the lazy dog';
    const lines = lay([row], 20);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.some((line) => (line.indent ?? 0) > 0)).toBe(true);
    const top = lines[lines.length - 1];
    const bottom = lines[0];
    const all = { start: point(0, top.segmentFromBottom, 0), end: point(0, 0, Array.from(bottom.plain).length) };
    expect(selectionText(lines, [row], all)).toBe(row);
    // From "quick" to "lazy": the spaces dropped at the breaks come back.
    const quick = top.plain.indexOf('quick');
    const lazyLine = lines.find((line) => line.plain.includes('lazy'))!;
    const lazyEnd = lazyLine.plain.indexOf('lazy') + 4;
    expect(selectionText(lines, [row], { start: point(0, top.segmentFromBottom, quick), end: point(0, lazyLine.segmentFromBottom, lazyEnd) }))
      .toBe('quick brown fox jumps over the lazy');
  });

  it('copies colored text without escape sequences', () => {
    const row = '\u001b[32m+ added\u001b[0m line';
    const lines = lay([row], 80);
    expect(selectionText(lines, [row], { start: point(0, 0, 2), end: point(0, 0, 13) })).toBe('added line');
  });
});

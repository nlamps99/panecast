import { DEFAULT_ATTR, parseAnsiRow } from './ansi';
import { codePointWidth } from './cellWidth';
import { layoutWidth, type VisualLine } from './layout';

/**
 * A place between two cells of one visual line: `cell` cells from its start
 * (0 up to the line's cell count). `row` and `segment` are the line's
 * `rowFromBottom` and `segmentFromBottom`, which older pages loading above
 * do not change.
 */
export type SelectionPoint = { row: number; segment: number; cell: number };
/** `start` comes before `end` in reading order. */
export type TerminalSelection = { start: SelectionPoint; end: SelectionPoint };
export type SelectedLine = VisualLine & { rowFromBottom: number; segmentFromBottom: number };

/** Marks, joiners, variation selectors, skin tones and tags stay with the character before them. */
const JOINS_PREVIOUS = /^[\p{M}‍︀-️\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]$/u;

/** Splits text into the characters a terminal line draws one cell (or two) for. */
export function cellTexts(text: string): string[] {
  const out: string[] = [];
  let joiner = false;
  for (const char of text) {
    // As `parseAnsiRow`: anything zero-width belongs to the character before it.
    if (out.length && (joiner || JOINS_PREVIOUS.test(char) || codePointWidth(char.codePointAt(0)!) === 0)) out[out.length - 1] += char;
    else out.push(char);
    joiner = char === '‍';
  }
  return out;
}

/** Cells as the line's layout counts them: wide text and symbols the monospace font lacks take two. */
export function cellWidths(cells: readonly string[]): number[] {
  return cells.map((text) => {
    const width = codePointWidth(text.codePointAt(0)!);
    return layoutWidth({ text, width: width === 0 ? 1 : width, attr: DEFAULT_ATTR });
  });
}

/**
 * How wide each cell is drawn on a phone, in points: GeistMono's advance, or
 * a full em for wide text and the symbols drawn from a fallback font (which
 * the layout counts as two cells but the phone draws narrower).
 */
export function drawnWidths(cells: readonly string[], fontSize: number, monoAdvanceEm: number): number[] {
  return cellWidths(cells).map((width) => (width === 2 ? fontSize : fontSize * monoAdvanceEm));
}

/** Columns from the line's start to before cell `cell`. */
export function columnOfCell(widths: readonly number[], cell: number): number {
  let column = 0;
  for (let i = 0; i < Math.min(cell, widths.length); i++) column += widths[i];
  return column;
}

/** The cell under column `column` (a fraction of a cell inside it), or the cell count past the text. */
export function cellAtColumn(widths: readonly number[], column: number): number {
  let at = 0;
  for (let i = 0; i < widths.length; i++) {
    if (column < at + widths[i]) return i;
    at += widths[i];
  }
  return widths.length;
}

/** The boundary between cells nearest to `column`. */
export function boundaryAtColumn(widths: readonly number[], column: number): number {
  let at = 0;
  for (let i = 0; i < widths.length; i++) {
    if (column < at + widths[i] / 2) return i;
    at += widths[i];
  }
  return widths.length;
}

type Kind = 'space' | 'rule' | 'cjk' | 'punct' | 'word';
const CJK_PUNCTUATION = /^[　-〿！-／：-＠［-｀｛-･‘-‟…—]/u;
const BREAKS_WORD = /^["'`()[\]{}<>,;|]/;

function kindOf(text: string, width: number): Kind {
  if (/^\s/u.test(text)) return 'space';
  const cp = text.codePointAt(0)!;
  // Box drawing and block elements frame text; they are never part of a word.
  if (cp >= 0x2500 && cp <= 0x259f) return 'rule';
  if (CJK_PUNCTUATION.test(text) || BREAKS_WORD.test(text)) return 'punct';
  return width === 2 && codePointWidth(cp) === 2 ? 'cjk' : 'word';
}

/**
 * What a long press selects, as [start, end) cells: the word under it (a
 * path or URL stays whole; Chinese text runs to the next punctuation), or
 * the line's text from its indentation on when the press is on blank space.
 * Null on an empty line.
 */
export function wordAt(line: VisualLine, cell: number): [number, number] | null {
  const cells = cellTexts(line.plain);
  const widths = cellWidths(cells);
  const kinds = cells.map((text, index) => kindOf(text, widths[index]));
  const first = kinds.findIndex((kind) => kind !== 'space');
  if (first < 0) return null;
  if (cell >= cells.length || kinds[cell] === 'space') {
    let last = kinds.length;
    while (last > first && kinds[last - 1] === 'space') last--;
    return [first, last];
  }
  const kind = kinds[cell];
  if (kind === 'punct' || kind === 'rule') return [cell, cell + 1];
  let start = cell, end = cell + 1;
  while (start > 0 && kinds[start - 1] === kind) start--;
  while (end < kinds.length && kinds[end] === kind) end++;
  // Sentence punctuation after a word is not part of it ("done." selects "done").
  if (kind === 'word') while (end - 1 > start && /^[.:!?]$/.test(cells[end - 1])) end--;
  return [start, end];
}

/** Reading order: higher rows come first, then a row's earlier segments, then cells left to right. */
export function comparePoints(a: SelectionPoint, b: SelectionPoint): number {
  if (a.row !== b.row) return b.row - a.row;
  if (a.segment !== b.segment) return b.segment - a.segment;
  return a.cell - b.cell;
}

export function orderedSelection(a: SelectionPoint, b: SelectionPoint): TerminalSelection {
  return comparePoints(a, b) <= 0 ? { start: a, end: b } : { start: b, end: a };
}

/** The row's text as the computer sent it, without colors (concealed text included, as terminals copy it). */
function plainRow(row: string): string {
  return parseAnsiRow(row).map((cell) => cell.text).join('');
}

/**
 * The selected text, one line per terminal row. A row wrapped over several
 * lines copies as one line, without the indentation added in front of its
 * continuation lines and with the spaces dropped at its breaks; a row trimmed
 * to the screen (a long rule) copies whole when it is selected to its end.
 *
 * `lines` are the view's lines, bottom-up; `rows` the rows they were laid out from.
 */
export function selectionText(lines: readonly SelectedLine[], rows: readonly string[], selection: TerminalSelection): string {
  const { start, end } = selection;
  const byRow = new Map<number, SelectedLine[]>();
  for (const line of lines) {
    if (line.rowFromBottom > start.row || line.rowFromBottom < end.row) continue;
    const list = byRow.get(line.rowFromBottom) ?? [];
    list.push(line);
    byRow.set(line.rowFromBottom, list);
  }
  const out: string[] = [];
  for (let row = start.row; row >= end.row; row--) {
    // Top to bottom: a row's first line has the highest segment.
    const segments = (byRow.get(row) ?? []).sort((a, b) => b.segmentFromBottom - a.segmentFromBottom);
    let joined = '';
    const offsets = new Map<number, number[]>();
    for (const line of segments) {
      const indent = line.indent ?? 0;
      const cells = cellTexts(line.plain);
      // Code-unit offset in `joined` of each cell boundary; the added indentation maps to the line's first character.
      const marks: number[] = [];
      for (let i = 0; i <= cells.length; i++) {
        if (i > indent) joined += cells[i - 1];
        marks.push(joined.length);
      }
      offsets.set(line.segmentFromBottom, marks);
    }
    const at = (point: SelectionPoint, fallback: number) => {
      const marks = offsets.get(point.segment);
      return marks ? marks[Math.min(point.cell, marks.length - 1)] : fallback;
    };
    const from = row === start.row ? at(start, 0) : 0;
    const to = row === end.row ? at(end, joined.length) : joined.length;
    const rowIndex = rows.length - 1 - row;
    out.push(rowIndex >= 0 && rowIndex < rows.length ? fromOriginal(plainRow(rows[rowIndex]), joined, from, to) : joined.slice(from, to));
  }
  return out.map((line) => line.trimEnd()).join('\n');
}

/**
 * `joined[from, to)` taken from the row's original text: the drawn lines
 * leave out characters (spaces at breaks, a right border, a rule's length)
 * but keep the rest in order. When they cannot be matched, the drawn text.
 */
function fromOriginal(original: string, joined: string, from: number, to: number): string {
  if (to <= from) return '';
  const position: number[] = [];
  let i = 0;
  for (let j = 0; j < joined.length; j++) {
    while (i < original.length && original[i] !== joined[j]) i++;
    if (i >= original.length) return joined.slice(from, to);
    position.push(i++);
  }
  const start = position[from];
  // Selected to the row's end: the rest of the original row (a rule's full length).
  const stop = to === joined.length ? original.length : position[to - 1] + 1;
  return original.slice(start, stop);
}

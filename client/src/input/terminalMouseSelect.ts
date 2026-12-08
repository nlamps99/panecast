import { displayLength } from '../terminal/layout';
import { cellTexts, comparePoints, type SelectionPoint, type TerminalSelection } from '../terminal/selection';

/**
 * Desktop: selecting terminal text with the mouse. The terminal is an
 * inverted list (newest line first in the document), and the browser's own
 * selection follows the document: dragging across lines highlighted the
 * wrong lines and parts. The selection is kept by row and cell instead
 * (as on phones), drawn with the CSS Custom Highlight API (boxes where
 * it is missing), and copied as the computer's rows.
 */
type LineLike = { rowFromBottom: number; segmentFromBottom: number; plain: string };

export const HIGHLIGHT_NAME = 'panecast-terminal-selection';
const STYLE_ID = 'panecast-terminal-selection-style';
const BOXES_ID = 'panecast-terminal-selection-boxes';
const COLOR = 'rgba(122, 162, 247, 0.38)';

/** The cell a character offset of the line's page text falls in. */
export function cellOfOffset(line: LineLike, offset: number): number {
  const cells = cellTexts(line.plain);
  let at = 0;
  for (let index = 0; index < cells.length; index++) {
    if (at >= offset) return index;
    at += displayLength(cells[index]);
  }
  return cells.length;
}

/** Where a cell starts in the line's page text. */
export function offsetOfCell(line: LineLike, cell: number): number {
  const cells = cellTexts(line.plain);
  let at = 0;
  for (let index = 0; index < Math.min(cell, cells.length); index++) at += displayLength(cells[index]);
  return at;
}

/** The part of one line a selection covers, in cells; null when the line is outside it. */
export function selectedCells(line: LineLike, selection: TerminalSelection): [number, number] | null {
  const here = (cell: number): SelectionPoint => ({ row: line.rowFromBottom, segment: line.segmentFromBottom, cell });
  const count = cellTexts(line.plain).length;
  if (comparePoints(here(count), selection.start) < 0 || comparePoints(here(0), selection.end) > 0) return null;
  const from = comparePoints(here(0), selection.start) < 0 ? selection.start.cell : 0;
  const to = comparePoints(here(count), selection.end) > 0 ? selection.end.cell : count;
  return to > from ? [from, to] : null;
}

/** The character offset of a point inside `element`'s text. */
export function textOffset(element: Element, node: Node, offset: number): number {
  const range = element.ownerDocument.createRange();
  range.setStart(element, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** A range over characters `from` to `to` of `element`'s text. */
export function rangeIn(element: Element, from: number, to: number): Range | null {
  const range = element.ownerDocument.createRange();
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let at = 0, started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (!started && from <= at + length) { range.setStart(node, Math.max(0, from - at)); started = true; }
    if (started && to <= at + length) { range.setEnd(node, Math.max(0, to - at)); return range; }
    at += length;
  }
  return null;
}

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void };
const registry = (): HighlightRegistry | null => {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  return css?.highlights && typeof (globalThis as { Highlight?: unknown }).Highlight === 'function' ? css.highlights : null;
};

/** Draws `ranges` as the terminal selection (and nothing when empty). */
export function paintSelection(ranges: Range[]): void {
  if (typeof document === 'undefined') return;
  const highlights = registry();
  if (highlights) {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = `::highlight(${HIGHLIGHT_NAME}) { background-color: ${COLOR}; }`;
      document.head.appendChild(style);
    }
    if (!ranges.length) { highlights.delete(HIGHLIGHT_NAME); return; }
    const Highlight = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight;
    highlights.set(HIGHLIGHT_NAME, new Highlight(...ranges));
    return;
  }
  // Older WebKit: boxes over the text, under the pointer's reach.
  let boxes = document.getElementById(BOXES_ID);
  if (!ranges.length) { boxes?.remove(); return; }
  if (!boxes) {
    boxes = document.createElement('div');
    boxes.id = BOXES_ID;
    Object.assign(boxes.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '5' });
    document.body.appendChild(boxes);
  }
  boxes.replaceChildren(...ranges.flatMap((range) => Array.from(range.getClientRects()).map((rect) => {
    const box = document.createElement('div');
    Object.assign(box.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, background: COLOR });
    return box;
  })));
}

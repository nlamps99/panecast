import { useEffect } from 'react';

import { pathAt } from '../terminal/paths';

/**
 * Desktop: ⌘-click a file path in the terminal's output to preview it, as in
 * VS Code's terminal. While ⌘ is held over a path the pointer becomes a hand.
 * Terminal lines carry `data-terminal-line` (input/terminalCopy), and the
 * pieces of a wrapped row are put back together first, so a path the wrap
 * cut in two is found whole. The 纯净 and 对话 messages carry
 * `data-path-text`. The character under the pointer comes from WebKit's
 * caret hit test.
 */
const LINES = '[data-terminal-line], [data-path-text]';

/** A terminal row whose lines were wrapped: its whole text, and where in it the clicked line's `offset` falls. */
export function rowText(pieces: readonly { text: string; indent: number; gap: boolean }[], clicked: number, offset: number): { text: string; at: number } {
  let text = '', at = offset;
  pieces.forEach((piece, index) => {
    const indent = index === 0 ? 0 : piece.indent;
    if (index > 0 && piece.gap) text += ' ';
    if (index === clicked) at = text.length + Math.max(0, offset - indent);
    text += piece.text.slice(indent);
  });
  return { text, at };
}
export function useTerminalPathClicks(enabled: boolean, onPath: (path: string) => void): void {
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    let hand: HTMLElement | null = null;
    const point = (event: MouseEvent): string | null => {
      const line = (event.target as Element | null)?.closest?.(LINES);
      if (!line) return null;
      const range = (document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }).caretRangeFromPoint?.(event.clientX, event.clientY);
      if (!range || !line.contains(range.startContainer)) return null;
      let offset = 0;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node === range.startContainer) return pathIn(line, offset + range.startOffset);
        offset += node.textContent?.length ?? 0;
      }
      return null;
    };
    // The clicked line's row, from all its wrapped lines on screen, top to bottom.
    const pathIn = (line: Element, offset: number): string | null => {
      const row = line.getAttribute('data-terminal-row');
      if (row === null) return pathAt(line.textContent ?? '', offset);
      const scope = line.closest('[data-testid="terminal-output-list"]') ?? document;
      const pieces = Array.from(scope.querySelectorAll(`[data-terminal-row="${row.replace(/[^\d-]/g, '')}"]`))
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      const clicked = pieces.indexOf(line);
      if (clicked < 0) return pathAt(line.textContent ?? '', offset);
      const { text, at } = rowText(pieces.map((piece) => ({ text: piece.textContent ?? '', indent: Number(piece.getAttribute('data-terminal-indent') ?? 0), gap: piece.hasAttribute('data-terminal-gap') })), clicked, offset);
      return pathAt(text, at);
    };
    const click = (event: MouseEvent) => {
      if (!event.metaKey || event.button !== 0) return;
      const path = point(event);
      if (!path) return;
      event.preventDefault(); event.stopPropagation();
      onPath(path);
    };
    const move = (event: MouseEvent) => {
      const line = event.metaKey ? (event.target as Element | null)?.closest?.(LINES) as HTMLElement | null : null;
      const next = line && point(event) ? line : null;
      if (next === hand) return;
      hand?.style.removeProperty('cursor');
      hand = next;
      if (hand) hand.style.cursor = 'pointer';
    };
    const release = (event: KeyboardEvent) => { if (event.key === 'Meta' && hand) { hand.style.removeProperty('cursor'); hand = null; } };
    document.addEventListener('click', click, true);
    document.addEventListener('mousemove', move, true);
    window.addEventListener('keyup', release, true);
    return () => {
      document.removeEventListener('click', click, true);
      document.removeEventListener('mousemove', move, true);
      window.removeEventListener('keyup', release, true);
      hand?.style.removeProperty('cursor');
    };
  }, [enabled, onPath]);
}

import { useEffect } from 'react';

import { pathAt } from '../terminal/paths';

/**
 * Desktop: ⌘-click a file path in the terminal's output to preview it, as in
 * VS Code's terminal. While ⌘ is held over a path the pointer becomes a hand.
 * Lines carry `data-terminal-line` (input/terminalCopy); the character under
 * the pointer comes from WebKit's caret hit test.
 */
export function useTerminalPathClicks(enabled: boolean, onPath: (path: string) => void): void {
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    let hand: HTMLElement | null = null;
    const point = (event: MouseEvent): string | null => {
      const line = (event.target as Element | null)?.closest?.('[data-terminal-line]');
      if (!line) return null;
      const range = (document as Document & { caretRangeFromPoint?(x: number, y: number): Range | null }).caretRangeFromPoint?.(event.clientX, event.clientY);
      if (!range || !line.contains(range.startContainer)) return null;
      let offset = 0;
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node === range.startContainer) return pathAt(line.textContent ?? '', offset + range.startOffset);
        offset += node.textContent?.length ?? 0;
      }
      return null;
    };
    const click = (event: MouseEvent) => {
      if (!event.metaKey || event.button !== 0) return;
      const path = point(event);
      if (!path) return;
      event.preventDefault(); event.stopPropagation();
      onPath(path);
    };
    const move = (event: MouseEvent) => {
      const line = event.metaKey ? (event.target as Element | null)?.closest?.('[data-terminal-line]') as HTMLElement | null : null;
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

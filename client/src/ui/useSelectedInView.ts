import { useCallback, useEffect, useRef } from 'react';
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollViewInstance } from 'react-native';

/** Room left beside the selected item, so the next one shows it can be scrolled to. */
const MARGIN = 28;

/**
 * Keeps the selected item of a horizontal row (terminal tabs, cmux windows)
 * on screen. The row stays where the person left it while the selected item
 * is already visible; when the selection lands off screen (a terminal opened
 * from the list, another workspace, the row laid out anew), it scrolls just
 * far enough to show it. Spread `scrollProps` on the ScrollView and give each
 * item `onLayout={itemLayout(key)}`.
 */
export function useSelectedInView(selected: string | null | undefined) {
  const scroll = useRef<ScrollViewInstance>(null);
  const row = useRef({ offset: 0, width: 0, selected: null as string | null, items: new Map<string, { x: number; width: number }>() });

  const reveal = useCallback((animated: boolean) => {
    const state = row.current;
    const item = state.selected ? state.items.get(state.selected) : undefined;
    if (!item || state.width <= 0) return;
    let next: number | null = null;
    if (item.x < state.offset + MARGIN) next = Math.max(0, item.x - MARGIN);
    else if (item.x + item.width > state.offset + state.width - MARGIN) next = item.x + item.width - state.width + MARGIN;
    if (next === null || Math.abs(next - state.offset) < 1) return;
    state.offset = next;
    scroll.current?.scrollTo({ x: next, animated });
  }, []);

  useEffect(() => {
    row.current.selected = selected ?? null;
    reveal(true);
  }, [selected, reveal]);

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    row.current.width = event.nativeEvent.layout.width;
    reveal(false);
  }, [reveal]);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    row.current.offset = event.nativeEvent.contentOffset.x;
  }, []);
  const itemLayout = useCallback((key: string) => (event: LayoutChangeEvent) => {
    const { x, width } = event.nativeEvent.layout;
    row.current.items.set(key, { x, width });
    if (key === row.current.selected) reveal(false);
  }, [reveal]);

  return { scrollProps: { ref: scroll, onLayout, onScroll, scrollEventThrottle: 32 }, itemLayout };
}

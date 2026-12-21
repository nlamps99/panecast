import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { windowLabel, type WindowInfo } from '../session/surfaces';
import { colors, fonts } from './theme';
import type { ActivityState } from '../session/terminalActivity';
import { TerminalActivityBadge } from './TerminalActivityBadge';
import { useSelectedInView } from './useSelectedInView';

type Props = {
  windows: readonly WindowInfo[];
  selectedId: string | null;
  onSelect: (windowId: string) => void;
  activity?: ActivityState;
  wrap?: boolean;
};

/**
 * Picks which cmux window's workspaces are listed. Hidden with a single window
 * (and with older cmux, which reports none), where it would only be noise.
 */
export function WindowChips({ windows, selectedId, onSelect, activity, wrap = false }: Props) {
  // The selected window's chip stays in view, wherever the row was scrolled.
  const row = useSelectedInView(selectedId);
  if (windows.length < 2) return null;
  const chips = windows.map((window) => {
    const selected = window.id === selectedId;
    const label = windowLabel(window);
    const count = window.workspaceCount;
    const running = Object.values(activity ?? {}).find(item => item.windowId === window.id && item.status === 'running');
    return (
      <Pressable
        key={window.id}
        onLayout={wrap ? undefined : row.itemLayout(window.id)}
        onPress={() => {
          if (!selected) onSelect(window.id);
        }}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.chip, wrap && styles.compact, selected && styles.chipSelected, (pressed || hovered) && !selected && styles.pressed]}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={[label, count !== null ? `${count} 个工作区` : null, window.key ? '电脑上正在用' : null]
          .filter(Boolean)
          .join('，')}
      >
        {running ? <TerminalActivityBadge activity={running} color={selected ? colors.canvas : colors.green} /> : window.key ? <View style={[styles.keyDot, selected && styles.keyDotSelected]} /> : null}
        <Text numberOfLines={1} style={[styles.label, wrap && styles.compactLabel, selected && styles.labelSelected]}>{label}</Text>
        {count !== null ? <Text style={[styles.count, selected && styles.countSelected]}>{count}</Text> : null}
      </Pressable>
    );
  });
  // Mac users can see all sources without having to discover a horizontal scroll gesture.
  if (wrap) return <View style={styles.wrapped}>{chips}</View>;
  return (
    <ScrollView horizontal {...row.scrollProps} style={styles.scroller} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
      {chips}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrapped: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 3 },
  compact: { maxWidth: '100%', height: 28, paddingHorizontal: 9, gap: 5 },
  compactLabel: { flexShrink: 1, fontSize: 12 },
  scroller: { height: 34, flexGrow: 0, flexShrink: 0 },
  row: { gap: 7 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: 13,
    borderRadius: 17,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  chipSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  pressed: { backgroundColor: colors.surfaceRaised },
  keyDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.green },
  keyDotSelected: { backgroundColor: colors.canvas },
  label: { color: colors.inkDim, fontSize: 13, fontWeight: '600' },
  labelSelected: { color: colors.canvas, fontWeight: '700' },
  count: { color: colors.muted, fontFamily: fonts.mono, fontSize: 11 },
  countSelected: { color: colors.canvas },
});

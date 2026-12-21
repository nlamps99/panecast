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
};

/**
 * Picks which cmux window's workspaces are listed. Hidden with a single window
 * (and with older cmux, which reports none), where it would only be noise.
 */
export function WindowChips({ windows, selectedId, onSelect, activity }: Props) {
  // The selected window's chip stays in view, wherever the row was scrolled.
  const row = useSelectedInView(selectedId);
  if (windows.length < 2) return null;
  return (
    <ScrollView horizontal {...row.scrollProps} style={styles.scroller} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
      {windows.map((window) => {
        const selected = window.id === selectedId;
        const label = windowLabel(window);
        const count = window.workspaceCount;
        const running = Object.values(activity ?? {}).find(item => item.windowId === window.id && item.status === 'running');
        return (
          <Pressable
            key={window.id}
            onLayout={row.itemLayout(window.id)}
            onPress={() => {
              if (!selected) onSelect(window.id);
            }}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.chip, selected && styles.chipSelected, (pressed || hovered) && !selected && styles.pressed]}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={[label, count !== null ? `${count} 个工作区` : null, window.key ? '电脑上正在用' : null]
              .filter(Boolean)
              .join('，')}
          >
            {running ? <TerminalActivityBadge activity={running} color={selected ? colors.canvas : colors.green} /> : window.key ? <View style={[styles.keyDot, selected && styles.keyDotSelected]} /> : null}
            <Text style={[styles.label, selected && styles.labelSelected]}>{label}</Text>
            {count !== null ? <Text style={[styles.count, selected && styles.countSelected]}>{count}</Text> : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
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

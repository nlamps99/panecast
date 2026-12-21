import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { StoredComputer } from '../state/computers';
import { appStore, type InboxWatch, type Machine } from '../state/appStore';
import { useAppState, useConnectionStatus, useStore, useWatchedInboxes } from '../state/hooks';
import { attentionCounts, attentionEntries } from '../session/attention';
import type { InboxState } from '../session/inboxStore';
import type { ActivityState } from '../session/terminalActivity';
import { desktopBridge } from '../platform/desktop';
import { runOrAlert } from './computerActions';
import { ComputerSheet, ComputerSwitcher } from './ComputerSwitcher';
import { useSheet } from './Sheet';
import { isGuest, statusColor, statusLabel } from './status';
import { TransportBadge } from './TransportBadge';
import { colors } from './theme';

/**
 * Under the 工作区 title on a phone or an iPad with more than one computer:
 * one button per computer, each saying whether it is online and what waits
 * there (▶ running, ● new results, ? questions), so another computer is one
 * tap away and its news shows without switching. ⋯ (or the current
 * computer's button) opens the full sheet: the demo, 添加电脑, 管理电脑. With
 * one computer, and on the desktop, it is the one-line `ComputerSwitcher`.
 */
export function ComputerBar() {
  const { machine, computers } = useAppState();
  const watches = useWatchedInboxes();
  const sheet = useSheet();
  if (!machine) return null;
  if (desktopBridge() || computers.computers.length < 2) return <ComputerSwitcher />;
  const currentId = machine.computer?.id ?? null;
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.bar} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
        {machine.mode === 'demo' ? <View style={[styles.chip, styles.current]} accessibilityRole="button" accessibilityState={{ selected: true }} accessibilityLabel="当前：演示">
          <View style={[styles.dot, { backgroundColor: colors.yellow }]} />
          <Text style={[styles.name, styles.currentName]}>演示</Text>
        </View> : null}
        {computers.computers.map((computer) => computer.id === currentId
          ? <CurrentChip key={computer.id} machine={machine} onPress={sheet.open} />
          : <OtherChip key={computer.id} computer={computer} watch={watches.find((watch) => watch.computer.id === computer.id) ?? null} />)}
        <Pressable onPress={sheet.open} hitSlop={6} style={({ pressed }) => [styles.chip, styles.more, pressed && styles.pressed]}
          accessibilityRole="button" accessibilityLabel="更多：演示、添加电脑、管理电脑">
          <Text style={styles.moreText}>⋯</Text>
        </Pressable>
      </ScrollView>
      <ComputerSheet sheet={sheet} />
    </>
  );
}

function CurrentChip({ machine, onPress }: { machine: Machine; onPress: () => void }) {
  const status = useConnectionStatus(machine.channel);
  const name = machine.computer?.name ?? '电脑';
  const stateText = statusLabel(status, isGuest(machine));
  const open = status.state === 'open';
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.chip, styles.current, pressed && styles.pressed]}
      accessibilityRole="button" accessibilityState={{ selected: true }} accessibilityLabel={`当前电脑：${name}，${stateText}`} accessibilityHint="切换电脑">
      <View style={[styles.dot, { backgroundColor: statusColor(status) }]} />
      <Text style={[styles.name, styles.currentName]} numberOfLines={1}>{name}</Text>
      {open ? <TransportBadge channel={machine.channel} /> : <Text style={[styles.state, { color: statusColor(status) }]} numberOfLines={1}>{stateText}</Text>}
    </Pressable>
  );
}

// One object each, so useSyncExternalStore sees an unchanged snapshot.
const NO_INBOX_STATE = { items: [] } as unknown as InboxState;
const NO_INBOX = { getState: () => NO_INBOX_STATE, subscribe: () => () => {} };
const NO_ACTIVITY_STATE: ActivityState = {};
const NO_ACTIVITY = { getState: () => NO_ACTIVITY_STATE, subscribe: () => () => {} };

function OtherChip({ computer, watch }: { computer: StoredComputer; watch: InboxWatch | null }) {
  const status = useConnectionStatus(watch?.channel ?? null);
  const { items } = useStore(watch?.inbox ?? NO_INBOX);
  const activity = useStore(watch?.activity ?? NO_ACTIVITY);
  const counts = attentionCounts(attentionEntries({ computerId: computer.id, items, activity, terminals: [] }));
  // A shared window has no watch: only its own terminal, nothing to report.
  const stateText = watch ? statusLabel(status, Boolean(computer.share)) : '';
  const news = [counts.question ? `${counts.question} 个等你回答` : '', counts.result ? `${counts.result} 个新结果` : '', counts.running ? `${counts.running} 个正在运行` : ''].filter(Boolean);
  return (
    <Pressable onPress={() => runOrAlert(() => appStore.select(computer.id, { stay: true }))} style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
      accessibilityRole="button" accessibilityLabel={[computer.name, stateText, ...news].filter(Boolean).join('，')} accessibilityHint="切换到这台电脑">
      <View style={[styles.dot, { backgroundColor: watch ? statusColor(status) : colors.mutedDim }]} />
      <Text style={styles.name} numberOfLines={1}>{computer.name}</Text>
      {counts.question ? <Text style={[styles.mark, styles.question]}>?{counts.question}</Text> : null}
      {counts.result ? <Text style={[styles.mark, { color: colors.blue }]}>●{counts.result}</Text> : null}
      {counts.running ? <Text style={[styles.mark, { color: colors.green }]}>▶{counts.running}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: { flexGrow: 0 },
  row: { gap: 7, alignItems: 'center', paddingVertical: 2 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 220,
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 15,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  current: { backgroundColor: colors.surfaceRaised, borderColor: colors.border },
  more: { paddingHorizontal: 12 },
  moreText: { color: colors.inkDim, fontSize: 14, fontWeight: '700', lineHeight: 16 },
  pressed: { opacity: 0.72 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  name: { flexShrink: 1, color: colors.inkDim, fontSize: 12.5, fontWeight: '500' },
  currentName: { color: colors.ink, fontWeight: '600' },
  state: { fontSize: 11, fontWeight: '500' },
  mark: { fontSize: 11.5, fontWeight: '700' },
  question: { color: colors.yellow },
});

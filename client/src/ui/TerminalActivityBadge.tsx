import { useSyncExternalStore } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { Machine } from '../state/appStore';
import type { AttentionKind } from '../session/attention';
import type { ActivityState, TerminalActivity } from '../session/terminalActivity';
import { colors } from './theme';

const empty: ActivityState = {};
const getEmpty = () => empty;
const subscribeEmpty = () => () => {};
export function useTerminalActivity(machine: Machine): ActivityState {
  return useSyncExternalStore(machine.activity?.subscribe ?? subscribeEmpty, machine.activity?.getState ?? getEmpty, getEmpty);
}

/**
 * A terminal's state beside its name: a spinner while it runs; otherwise a
 * yellow 「?」 while its agent waits for an answer, or a blue dot for a
 * finished turn not yet looked at (session/attention.ts).
 */
export function TerminalActivityBadge({ activity, attention, color = colors.green }: { activity?: TerminalActivity; attention?: AttentionKind; color?: string }) {
  if (attention === 'question') return <View style={styles.question} accessibilityLabel="等你回答" testID="terminal-question-mark"><Text style={styles.questionText}>?</Text></View>;
  if (activity?.status === 'running' || attention === 'running') return <ActivityIndicator size={12} color={color} accessibilityLabel="正在运行" testID="terminal-running-indicator" />;
  if (attention === 'result') return <View style={styles.dot} accessibilityLabel="有新结果" testID="terminal-result-dot" />;
  return null;
}

/** What a terminal's mark says, for its accessibility value. */
export function attentionText(kind: AttentionKind | undefined, running = false): string | undefined {
  if (kind === 'question') return '等你回答';
  if (running || kind === 'running') return '正在运行';
  return kind === 'result' ? '有新结果' : undefined;
}

const styles = StyleSheet.create({
  dot: { width: 8, height: 8, borderRadius: 4, marginHorizontal: 2, backgroundColor: colors.blue },
  question: { width: 14, height: 14, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.yellow },
  questionText: { color: colors.canvas, fontSize: 10, lineHeight: 14, fontWeight: '800' },
});

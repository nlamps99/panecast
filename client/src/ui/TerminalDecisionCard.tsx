import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { decisionKeys, questionKeyFocus, selectionKeys } from '../input/questionKeys';
import type { Key } from '../protocol/keys';
import type { ScreenState } from '../protocol/screen';
import type { TerminalDecision } from '../session/terminalPrompt';
import type { TerminalSession } from '../session/terminalSession';
import { colors } from './theme';

/**
 * A question or permission prompt the terminal is asking, docked directly
 * above the composer within thumb reach. With a hardware/desktop keyboard it
 * answers keys too while the message box is empty: a number picks that option,
 * ↑/↓ move, Enter confirms, Esc cancels.
 */
export function TerminalDecisionCard({
  decision,
  screen,
  session,
  enabled,
  onShowTerminal,
}: {
  decision: TerminalDecision;
  screen: ScreenState;
  session: TerminalSession;
  enabled: boolean;
  onShowTerminal(): void;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const send = async (keys: Key[]) => {
    if (!enabled) return;
    const receipt = await session.sendPromptKeys(keys, screen);
    setMessage(receipt.status === 'sent' ? null : receipt.message);
  };
  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled || typeof window === 'undefined' || typeof document === 'undefined') return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !questionKeyFocus(document)) return;
      const keys = decisionKeys(decision, event);
      if (!keys) return;
      // Ahead of the message box, which would otherwise take Enter and the digits.
      event.preventDefault();
      event.stopPropagation();
      if (keys.length) void send(keys);
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });

  const actionChip = (label: string, key: string, primary = false) => (
    <Pressable
      key={key}
      disabled={!enabled}
      style={[styles.button, primary && styles.primaryButton, !enabled && styles.disabled]}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => void send([{ name: key }])}
    >
      <Text style={[styles.buttonText, primary && styles.primaryButtonText]}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={styles.card} testID="terminal-decision">
      <View style={styles.headerRow}>
        <View style={styles.badge}>
          <View style={styles.badgeDot} />
          <Text style={styles.heading}>需要确认</Text>
        </View>
        <Pressable onPress={onShowTerminal} accessibilityRole="button" hitSlop={8}>
          <Text style={styles.terminalLink}>查看终端 →</Text>
        </Pressable>
      </View>
      <Text style={styles.title} numberOfLines={3}>{decision.title}</Text>
      <ScrollView style={styles.options} keyboardShouldPersistTaps="handled">
        {decision.options.map((option, index) => {
          const isSelected = index === decision.selectedIndex;
          return (
            <Pressable
              key={option.number}
              disabled={!enabled || decision.selectedIndex === null}
              style={[styles.option, isSelected && styles.selected]}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={`选择 ${option.label}`}
              onPress={() => {
                if (decision.selectedIndex === null || isSelected) return;
                void send(selectionKeys(decision.selectedIndex, index));
              }}
            >
              <Text style={[styles.optionMark, isSelected && styles.optionMarkSelected]}>
                {isSelected ? '●' : '○'}
              </Text>
              <Text style={[styles.optionText, isSelected && styles.optionTextSelected]}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={styles.row}>
        {actionChip('确认当前选择', 'enter', true)}
        {actionChip('取消', 'escape')}
        {decision.multiSelect ? actionChip('勾选当前项', 'space') : null}
        {decision.multipleQuestions ? actionChip('下一题', 'tab') : null}
        {actionChip('上一项', 'up')}
        {actionChip('下一项', 'down')}
      </View>
      {message ? <Text style={styles.error}>{message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 12,
    marginVertical: 6,
    padding: 13,
    gap: 9,
    borderRadius: 18,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  badgeDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.yellow,
  },
  heading: {
    color: colors.yellow,
    fontSize: 12,
    fontWeight: '600',
  },
  terminalLink: {
    color: colors.inkDim,
    fontSize: 12,
    fontWeight: '500',
  },
  title: {
    color: colors.terminalText,
    fontSize: 14.5,
    fontWeight: '500',
    lineHeight: 21,
  },
  options: { maxHeight: 176 },
  option: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    marginBottom: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
  },
  selected: {
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
  },
  optionMark: {
    color: colors.muted,
    fontSize: 12,
  },
  optionMarkSelected: {
    color: colors.terminalText,
  },
  optionText: {
    flex: 1,
    color: colors.inkDim,
    fontSize: 13.5,
    lineHeight: 19,
  },
  optionTextSelected: {
    color: colors.terminalText,
    fontWeight: '500',
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  button: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
  },
  primaryButton: {
    backgroundColor: colors.terminalText,
  },
  buttonText: {
    color: colors.ink,
    fontSize: 12.5,
    fontWeight: '500',
  },
  primaryButtonText: {
    color: colors.terminal,
    fontWeight: '600',
  },
  disabled: { opacity: 0.4 },
  error: { color: colors.red, fontSize: 12, lineHeight: 18 },
});

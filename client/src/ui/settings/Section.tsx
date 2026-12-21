import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon, type IconName } from '../Icon';
import { colors } from '../theme';

export type SettingsTint = 'blue' | 'green' | 'indigo' | 'purple' | 'orange' | 'red' | 'teal' | 'sky' | 'graphite';

const TINT_BG: Record<SettingsTint, string> = {
  blue: '#2563eb',
  green: '#16a34a',
  indigo: '#4f46e5',
  purple: '#9333ea',
  orange: '#ea580c',
  red: '#dc2626',
  teal: '#0d9488',
  sky: '#0284c7',
  graphite: '#3f3f46',
};

/** A 30x30 rounded colorful icon tile inspired by cmux 2.0 SettingsTile. */
export function SettingsTile({
  icon,
  initials,
  tint = 'graphite',
  size = 30,
}: {
  icon?: IconName;
  initials?: string;
  tint?: SettingsTint;
  size?: number;
}) {
  const radius = Math.round(size * 0.28);
  return (
    <View style={[settingsStyles.tile, { width: size, height: size, borderRadius: radius, backgroundColor: TINT_BG[tint] }]}>
      {initials ? (
        <Text style={[settingsStyles.tileInitials, { fontSize: Math.round(size * 0.42) }]}>{initials}</Text>
      ) : icon ? (
        <Icon name={icon} size={Math.round(size * 0.56)} color="#ffffff" />
      ) : null}
    </View>
  );
}

/** A titled card of rows, iOS inset-grouped settings style. */
export function Section({
  title,
  icon,
  tint,
  footnote,
  children,
}: {
  title?: string;
  icon?: IconName;
  tint?: SettingsTint;
  footnote?: string;
  children: ReactNode;
}) {
  return (
    <View style={settingsStyles.section}>
      {title ? (
        <View style={settingsStyles.sectionHeaderRow}>
          {icon ? <SettingsTile icon={icon} tint={tint} size={20} /> : null}
          <Text style={settingsStyles.sectionTitle}>{title}</Text>
        </View>
      ) : null}
      <View style={settingsStyles.card}>{children}</View>
      {footnote ? <Text style={settingsStyles.footnote}>{footnote}</Text> : null}
    </View>
  );
}

/** An iOS Settings navigation row with leading tile, title/detail, value, and chevron. */
export function NavRow({
  icon,
  initials,
  tint = 'graphite',
  title,
  detail,
  value,
  divided = false,
  onPress,
}: {
  icon?: IconName;
  initials?: string;
  tint?: SettingsTint;
  title: string;
  detail?: string;
  value?: string;
  divided?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [settingsStyles.row, divided && settingsStyles.divided, pressed && settingsStyles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={[title, detail, value].filter(Boolean).join('，')}
    >
      <SettingsTile icon={icon} initials={initials} tint={tint} />
      <View style={settingsStyles.rowText}>
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>{title}</Text>
        {detail ? <Text style={settingsStyles.rowDetail} numberOfLines={1}>{detail}</Text> : null}
      </View>
      {value ? <Text style={settingsStyles.rowValue} numberOfLines={1}>{value}</Text> : null}
      <Icon name="forward" size={13} color={colors.muted} />
    </Pressable>
  );
}

/** A full-width button row; `divided` draws a line above it. */
export function ActionRow({
  label,
  destructive,
  divided = true,
  onPress,
}: {
  label: string;
  destructive?: boolean;
  divided?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [settingsStyles.row, divided && settingsStyles.divided, pressed && settingsStyles.pressed]}
      accessibilityRole="button"
    >
      <Text style={[settingsStyles.action, destructive && settingsStyles.destructive]}>{label}</Text>
    </Pressable>
  );
}

export function Stepper({ label, a11y, disabled, onPress }: { label: string; a11y: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={{ top: 6, bottom: 6 }}
      style={({ pressed }) => [settingsStyles.stepper, (pressed || disabled) && settingsStyles.stepperDim]}
      accessibilityRole="button"
      accessibilityLabel={a11y}
    >
      <Text style={settingsStyles.stepperText}>{label}</Text>
    </Pressable>
  );
}

export const settingsStyles = StyleSheet.create({
  section: { gap: 7 },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 },
  sectionTitle: { color: colors.inkDim, fontSize: 13, fontWeight: '600', letterSpacing: 0.2 },
  card: {
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    overflow: 'hidden',
  },
  footnote: { color: colors.muted, fontSize: 12, lineHeight: 17, paddingHorizontal: 6 },
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  tileInitials: { color: '#ffffff', fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  pressed: { backgroundColor: colors.surfaceRaised },
  rowText: { flex: 1, gap: 2, minWidth: 0 },
  rowTitle: { color: colors.ink, fontSize: 15.5, fontWeight: '500' },
  rowDetail: { color: colors.muted, fontSize: 12.5, lineHeight: 17 },
  rowValue: { color: colors.muted, fontSize: 13.5 },
  grow: { flex: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  action: { flex: 1, color: colors.ink, fontSize: 15, fontWeight: '600', textAlign: 'center' },
  destructive: { color: colors.red },
  stepper: { width: 42, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceRaised },
  stepperDim: { opacity: 0.45 },
  stepperText: { color: colors.ink, fontSize: 16, fontWeight: '600' },
});

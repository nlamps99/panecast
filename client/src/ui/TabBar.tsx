import type { BottomTabBarProps } from 'expo-router/tabs';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { AttentionKind } from '../session/attention';
import type { TerminalActivity } from '../session/terminalActivity';
import { GlassSurface } from './GlassSurface';
import { Icon, type IconName } from './Icon';
import { TerminalActivityBadge } from './TerminalActivityBadge';
import { colors } from './theme';

export type ActiveSessionPill = {
  title: string;
  workspaceTitle: string;
  kindBadge: string | null;
  activity?: TerminalActivity;
  attention?: AttentionKind;
  onOpen: () => void;
};

type Props = BottomTabBarProps & {
  /** Route names in display order; routes omitted from `order` stay routable without occupying a tab slot. */
  order: readonly string[];
  /** Hidden on these routes (the terminal needs the whole height). */
  hiddenOn: readonly string[];
  badges: Readonly<Record<string, number>>;
  /** Live mini-player pill floating above the tab bar when a session is open. */
  activeSession?: ActiveSessionPill | null;
};

const ICONS: Record<string, IconName> = {
  index: 'workspaces',
  terminal: 'terminal',
  inbox: 'inbox',
  settings: 'settings',
  sources: 'sparkles',
};

/** A floating 4-tab Liquid Glass capsule bar with an active-session live mini pill above it. */
export function TabBar({ state, descriptors, navigateToTab, order, hiddenOn, badges, activeSession }: Props) {
  const insets = useSafeAreaInsets();
  const focused = state.routes[state.index];
  if (hiddenOn.includes(focused.name)) return null;

  const visibleRoutes = [...state.routes]
    .filter((route) => order.includes(route.name))
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));

  const running = activeSession?.activity?.status === 'running';
  const waiting = activeSession?.attention === 'question';
  const statusTag = waiting ? '待确认' : running ? '运行中' : '继续';

  return (
    <View style={[styles.wrapper, { paddingBottom: Math.max(insets.bottom - 4, 8) }]}>
      {activeSession ? (
        <GlassSurface style={styles.liveGlass} fallbackStyle={styles.liveFallback} glassStyle="regular" interactive>
          <Pressable
            testID="active-session-pill"
            onPress={activeSession.onOpen}
            style={({ pressed }) => [styles.liveRow, pressed && styles.itemPressed]}
            accessibilityRole="button"
            accessibilityLabel={`回到当前会话：${activeSession.title}${activeSession.workspaceTitle ? `，${activeSession.workspaceTitle}` : ''}，${statusTag}`}
          >
            {running || activeSession.attention ? (
              <TerminalActivityBadge activity={activeSession.activity} attention={activeSession.attention} />
            ) : (
              <View style={styles.liveDot} />
            )}
            {activeSession.kindBadge ? <Text style={styles.liveKindBadge}>{activeSession.kindBadge}</Text> : null}
            <Text style={styles.liveTitle} numberOfLines={1}>
              {activeSession.title}
              {activeSession.workspaceTitle ? <Text style={styles.liveWorkspace}>{` · ${activeSession.workspaceTitle}`}</Text> : null}
            </Text>
            <View style={[styles.liveCta, waiting && styles.liveCtaWaiting, running && !waiting && styles.liveCtaRunning]}>
              <Text style={[styles.liveCtaText, waiting && { color: colors.yellow }, running && !waiting && { color: colors.green }]}>
                {statusTag}
              </Text>
              <Icon name="forward" size={11} color={waiting ? colors.yellow : running ? colors.green : colors.inkDim} />
            </View>
          </Pressable>
        </GlassSurface>
      ) : null}
      <GlassSurface style={styles.bar} fallbackStyle={styles.barFallback} glassStyle="regular" interactive>
        {visibleRoutes.map((route) => {
          const { options } = descriptors[route.key];
          const label = typeof options.title === 'string' ? options.title : route.name;
          const active = route.key === focused.key;
          const tint = active ? colors.ink : colors.muted;
          const badge = badges[route.name] ?? 0;
          return (
            <Pressable
              key={route.key}
              onPress={() => navigateToTab(route.key)}
              style={({ pressed }) => [styles.item, active && styles.itemActive, pressed && !active && styles.itemPressed]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={badge > 0 ? `${label}，${badge} 条未读` : label}
            >
              <Icon name={ICONS[route.name] ?? 'workspaces'} size={18} color={tint} />
              <Text style={[styles.label, { color: tint }, active && styles.labelActive]}>{label}</Text>
              {badge > 0 ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{badge > 99 ? '99+' : badge}</Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { paddingHorizontal: 14, paddingTop: 6, gap: 7, backgroundColor: colors.canvas },
  liveGlass: {
    borderRadius: 20,
    overflow: 'hidden',
  },
  liveFallback: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  liveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    paddingLeft: 13,
    paddingRight: 10,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.green,
  },
  liveKindBadge: {
    color: colors.inkDim,
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    overflow: 'hidden',
  },
  liveTitle: {
    flex: 1,
    color: colors.ink,
    fontSize: 13,
    fontWeight: '600',
  },
  liveWorkspace: {
    color: colors.muted,
    fontWeight: '400',
  },
  liveCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: colors.surfaceRaised,
  },
  liveCtaWaiting: {
    backgroundColor: 'rgba(251, 191, 36, 0.16)',
  },
  liveCtaRunning: {
    backgroundColor: 'rgba(52, 211, 153, 0.14)',
  },
  liveCtaText: {
    color: colors.inkDim,
    fontSize: 11.5,
    fontWeight: '700',
  },
  bar: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    borderRadius: 28,
    overflow: 'hidden',
  },
  barFallback: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  item: { flex: 1, height: 50, alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 24 },
  itemActive: { backgroundColor: colors.surfaceRaised },
  itemPressed: { opacity: 0.72 },
  label: { fontSize: 11, fontWeight: '500', letterSpacing: 0.1 },
  labelActive: { fontWeight: '700' },
  badge: {
    position: 'absolute',
    top: 4,
    right: '22%',
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.red,
  },
  badgeText: { color: colors.canvas, fontSize: 10, fontWeight: '700' },
});

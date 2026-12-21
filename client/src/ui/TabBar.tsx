import type { BottomTabBarProps } from 'expo-router/tabs';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassSurface } from './GlassSurface';
import { Icon, type IconName } from './Icon';
import { colors } from './theme';

type Props = BottomTabBarProps & {
  /** Route names in display order. */
  order: readonly string[];
  /** Hidden on these routes (the terminal needs the whole height). */
  hiddenOn: readonly string[];
  badges: Readonly<Record<string, number>>;
};

const ICONS: Record<string, IconName> = {
  index: 'workspaces',
  terminal: 'terminal',
  inbox: 'inbox',
  settings: 'settings',
  sources: 'sparkles',
};

/** A floating Liquid Glass capsule tab bar in the style of cmux 2.0 iOS. */
export function TabBar({ state, descriptors, navigateToTab, order, hiddenOn, badges }: Props) {
  const insets = useSafeAreaInsets();
  const focused = state.routes[state.index];
  if (hiddenOn.includes(focused.name)) return null;

  return (
    <View style={[styles.wrapper, { paddingBottom: Math.max(insets.bottom - 4, 8) }]}>
      <GlassSurface style={styles.bar} fallbackStyle={styles.barFallback} glassStyle="regular" interactive>
        {[...state.routes].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)).map((route) => {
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
  wrapper: { paddingHorizontal: 14, paddingTop: 6, backgroundColor: colors.canvas },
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
  label: { fontSize: 10.5, fontWeight: '500', letterSpacing: 0.1 },
  labelActive: { fontWeight: '700' },
  badge: {
    position: 'absolute',
    top: 4,
    right: '18%',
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

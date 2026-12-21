import { router, usePathname } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { restartToUpdate, useDesktopUpdate } from '../platform/desktopUpdate';
import { useMachine, useStore } from '../state/hooks';
import { hoverTitle } from './ContextMenu';
import { shortcutLabel, useSidebarState } from './desktopShell';
import { Icon, type IconName } from './Icon';
import { colors } from './theme';
import { WorkspaceSidebar } from './WorkspaceSidebar';

/** `key`: the shortcut that opens the page (⌘L puts the cursor in the terminal). */
const PAGES: { path: string; label: string; icon: IconName; key?: string }[] = [
  { path: '/terminal', label: '终端', icon: 'terminal', key: 'L' },
  { path: '/sources', label: '来源', icon: 'sparkles' },
  { path: '/inbox', label: '收件箱', icon: 'inbox' },
  { path: '/settings', label: '设置', icon: 'settings', key: ',' },
];

/**
 * The desktop window's left column on every page: computers, windows,
 * workspaces and terminals, then the other pages. It replaces the phone's
 * workspace list, back button and bottom tab bar. 显示 › 显示/隐藏侧栏 hides
 * it; it stays mounted, so its filter and dialogs survive.
 */
export function DesktopSidebar() {
  const pathname = usePathname();
  const { inbox } = useMachine();
  const { unread } = useStore(inbox);
  const update = useDesktopUpdate();
  const { hidden } = useSidebarState();
  return <View style={[styles.column, hidden && styles.hidden]}>
    <WorkspaceSidebar />
    {update?.state === 'ready' ? <Pressable onPress={() => { void restartToUpdate(); }} style={({ pressed }) => [styles.update, pressed && styles.itemPressed]}
      accessibilityRole="button" accessibilityLabel={`新版本 ${update.version} 已安装，重启后使用`}>
      <Text style={styles.updateText} numberOfLines={1}>新版本 {update.version} 已就绪</Text>
      <Text style={styles.updateAction}>重启</Text>
    </Pressable> : null}
    <View style={styles.nav} accessibilityRole="tablist">
      {PAGES.map((page) => {
        const active = pathname === page.path;
        const badge = page.path === '/inbox' ? unread : 0;
        return <Pressable key={page.path} ref={hoverTitle(page.key ? `${page.label}（${shortcutLabel(page.key)}）` : page.label)} onPress={() => router.navigate(page.path as never)} style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.item, (active || hovered) && styles.itemActive, pressed && styles.itemPressed]}
          accessibilityRole="tab" accessibilityState={{ selected: active }} accessibilityLabel={badge ? `${page.label}，${badge} 条未读` : page.label}>
          <Icon name={page.icon} size={15} color={active ? colors.ink : colors.muted} />
          <Text style={[styles.label, active && styles.labelActive]} numberOfLines={1}>{page.label}</Text>
          {badge ? <Text style={styles.badge}>{badge > 99 ? '99+' : badge}</Text> : null}
        </Pressable>;
      })}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  column: { width: 276, flexShrink: 0, backgroundColor: colors.surfaceSunken, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.divider },
  hidden: { display: 'none' },
  // One line: four pages share the column as a capsule bar.
  nav: { flexDirection: 'row', gap: 1, margin: 7, padding: 3, borderRadius: 20, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  item: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 1, paddingVertical: 8, borderRadius: 17 },
  itemActive: { backgroundColor: colors.surfaceRaised },
  itemPressed: { opacity: 0.72 },
  label: { flexShrink: 1, color: colors.muted, fontSize: 11.5, fontWeight: '500' },
  labelActive: { color: colors.ink, fontWeight: '700' },
  update: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 10, marginBottom: 6, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 14, backgroundColor: colors.surfaceRaised },
  updateText: { flex: 1, color: colors.ink, fontSize: 12.5, fontWeight: '500' },
  updateAction: { color: colors.green, fontSize: 12.5, fontWeight: '700' },
  badge: { color: colors.canvas, backgroundColor: colors.red, borderRadius: 8, overflow: 'hidden', paddingHorizontal: 5, fontSize: 10.5, fontWeight: '700' },
});

import { router, usePathname } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated as RNAnimated, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { inboxTarget, shouldAnnounce } from '../session/inboxRouting';
import type { InboxItem, InboxState } from '../session/inboxStore';
import { appStore, type InboxWatch, type Machine } from '../state/appStore';
import { useAppState, useStore, useWatchedInboxes } from '../state/hooks';
import { openOnComputer, openSurface } from '../state/navigation';
import { Alert } from '../platform/alert';
import { GlassSurface } from './GlassSurface';
import { colors } from './theme';
import { notifications } from '../notifications/instance';
import { notificationGroup } from '../notifications/preferences';
import { desktopBridge } from '../platform/desktop';

const SHOW_MS = 4_000;
/** An upward drag past this many points dismisses the banner, as with system notifications. */
const DISMISS_DRAG = 24;

/** `watch`: the item came from another computer's inbox-only connection. */
type Shown = { id: string; machine: Machine; seq: number; watch: InboxWatch | null };

// One object, so useSyncExternalStore sees an unchanged snapshot.
const NO_INBOX_STATE = { items: [] } as unknown as InboxState;
const NO_INBOX = { getState: () => NO_INBOX_STATE, subscribe: () => () => {} };

/** On the desktop the banner is a notification-sized card in the top-right corner, not a strip across the window. */
const DESKTOP_WIDTH = 420;

/**
 * A short banner at the top of the screen when an inbox item arrives and the
 * user is not on that item's terminal (nor on the inbox), from this computer
 * or another paired one the app watches (`AppStore.watchedInboxes`; it then
 * names the computer). Tapping it opens the terminal, switching computers
 * first if needed; swiping it up dismisses it, so the header and its buttons
 * underneath are usable right away. Mount it once inside the root layout, after the navigator: it
 * positions itself absolutely over the screens and lets touches through
 * around the banner. Renders nothing without a connected computer.
 */
export function InboxToast() {
  const { machine } = useAppState();
  return machine ? <MachineToast machine={machine} /> : null;
}

function MachineToast({ machine }: { machine: Machine }) {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  const seq = useRef(0);
  const groups = useRef(new Map<string, number>());
  const [shown, setShown] = useState<Shown | null>(null);
  const { items } = useStore(machine.inbox);
  const { workspaces, surfaces } = useStore(machine.workspaces);
  const watches = useWatchedInboxes();
  const { items: watchedItems } = useStore(shown?.watch?.inbox ?? NO_INBOX);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(
    () =>
      machine.inbox.onNew((item) => {
        const computerId = machine.computer?.id ?? null;
        if (!notifications.allowsItem(item, computerId)) return;
        const seconds = computerId ? notifications.rules(computerId).getState().preferences.dedupe_seconds : 0;
        const key = notificationGroup(item), now = Date.now();
        for (const [group, at] of groups.current) if (now - at > 3600_000) groups.current.delete(group);
        if (seconds && now - (groups.current.get(key) ?? -Infinity) < seconds * 1000) return;
        groups.current.set(key, now);
        if (!shouldAnnounce(item, pathnameRef.current, machine.session.getState().target)) return;
        seq.current += 1;
        setShown({ id: item.id, machine, seq: seq.current, watch: null });
        AccessibilityInfo.announceForAccessibility(`新通知：${item.title}`);
      }),
    [machine],
  );

  // Another computer's news: it is never on screen, and 收件箱 shows only this computer's.
  // The desktop posts system notifications for those already (notifications/desktop.ts).
  useEffect(() => {
    if (desktopBridge()) return;
    const stops = watches.map((watch) => watch.inbox.onNew((item) => {
      const computerId = watch.computer.id;
      if (!notifications.allowsItem(item, computerId)) return;
      const seconds = notifications.rules(computerId).getState().preferences.dedupe_seconds;
      const key = `${computerId}\u0000${notificationGroup(item)}`, now = Date.now();
      if (seconds && now - (groups.current.get(key) ?? -Infinity) < seconds * 1000) return;
      groups.current.set(key, now);
      seq.current += 1;
      setShown({ id: item.id, machine, seq: seq.current, watch });
      AccessibilityInfo.announceForAccessibility(`${watch.computer.name} 的新通知：${item.title}`);
    }));
    return () => { for (const stop of stops) stop(); };
  }, [watches, machine]);

  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown((current) => (current === shown ? null : current)), SHOW_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const drag = useMemo(() => new RNAnimated.Value(0), []);
  const swipe = useMemo(() => PanResponder.create({
    // Only an upward drag, taken from the Pressable underneath (which lets go); taps still open the item.
    onMoveShouldSetPanResponderCapture: (_, g) => g.dy < -6 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => drag.setValue(Math.min(0, g.dy)),
    onPanResponderRelease: (_, g) => {
      if (g.dy < -DISMISS_DRAG || g.vy < -0.5) setShown(null);
      else RNAnimated.spring(drag, { toValue: 0, useNativeDriver: true }).start();
    },
    onPanResponderTerminate: () => RNAnimated.spring(drag, { toValue: 0, useNativeDriver: true }).start(),
  }), [drag]);
  useEffect(() => { drag.setValue(0); }, [shown, drag]);

  // Hide once the item is read (or deleted) elsewhere, or when the user switches computer.
  const watch = shown?.watch ?? null;
  const item = !shown || shown.machine !== machine ? undefined
    // By inbox: a rename or an account refresh replaces the watch record, not its connection.
    : watch ? (watches.some((w) => w.inbox === watch.inbox) ? watchedItems.find((i) => i.id === shown.id) : undefined)
    : items.find((i) => i.id === shown.id);
  const visible = item !== undefined && !item.read && (watch !== null || pathname !== '/inbox');

  const open = (target: InboxItem) => {
    setShown(null);
    if (watch) { openWatched(watch, target); return; }
    machine.inbox.markRead(target.id);
    if (target.sourceId && target.threadId) { router.navigate({ pathname: '/sources', params: { sourceId: target.sourceId, threadId: target.threadId } }); return; }
    const surface = inboxTarget(target, surfaces);
    if (surface) openSurface(machine, surface.workspaceId, surface.surfaceId);
    else router.navigate('/inbox');
  };

  const where = item ? (watch ? item.subtitle ?? null : item.subtitle ?? workspaces.find((w) => w.id === item.workspaceId)?.title ?? null) : null;
  const subtitle = watch ? [watch.computer.name, where].filter(Boolean).join(' · ') : where;

  const desktop = desktopBridge() !== null;
  return (
    <View style={[styles.host, desktop ? styles.desktopHost : { top: insets.top + 6, left: insets.left + 12, right: insets.right + 12 }]}>
      {visible && shown ? (
        <Animated.View key={shown.seq} entering={FadeInUp.duration(180)} exiting={FadeOutUp.duration(160)}>
          <RNAnimated.View style={{ transform: [{ translateY: drag }] }} {...swipe.panHandlers}>
          <GlassSurface style={styles.glassWrap} fallbackStyle={styles.glassFallback} glassStyle="regular" interactive>
            <Pressable
              onPress={() => open(item)}
              style={({ pressed }) => [styles.card, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityHint={watch ? `切换到 ${watch.computer.name} 并打开对应的终端，向上滑动可以关闭` : '打开对应的终端，向上滑动可以关闭'}
              accessibilityActions={[{ name: 'escape', label: '关闭' }]}
              onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === 'escape') setShown(null); }}
            >
              <View style={[styles.badgeCircle, item.needsInput && styles.badgeCircleNeedsInput]}>
                <Text style={styles.badgeMark}>{item.needsInput ? '?' : '●'}</Text>
              </View>
              <View style={styles.textCol}>
                <View style={styles.top}>
                  {item.needsInput ? <Text style={styles.chip}>待回应</Text> : null}
                  <Text style={styles.title} numberOfLines={1}>
                    {item.title}
                  </Text>
                </View>
                {subtitle ? (
                  <Text style={styles.subtitle} numberOfLines={1}>
                    {subtitle}
                  </Text>
                ) : null}
                {item.body ? (
                  <Text style={styles.body} numberOfLines={1}>
                    {item.body}
                  </Text>
                ) : null}
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          </GlassSurface>
          </RNAnimated.View>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** Another computer's item: switch to that computer, then open its terminal (or its 来源 thread, or 收件箱). */
function openWatched(watch: InboxWatch, target: InboxItem) {
  watch.inbox.markRead(target.id);
  const computerId = watch.computer.id;
  const { workspaceId, surfaceId } = target;
  const open = workspaceId && surfaceId
    ? openOnComputer(computerId, { workspaceId, surfaceId, title: '终端', workspaceTitle: '工作区', windowId: null, at: Date.now() })
    : appStore.select(computerId, { stay: true }).then(() => {
      if (target.sourceId && target.threadId) router.navigate({ pathname: '/sources', params: { sourceId: target.sourceId, threadId: target.threadId } });
      else router.navigate('/inbox');
    });
  open.catch((error: unknown) => Alert.alert(`打不开 ${watch.computer.name} 上的这条通知`, error instanceof Error ? error.message : String(error)));
}

const styles = StyleSheet.create({
  host: { position: 'absolute', zIndex: 100, pointerEvents: 'box-none' },
  desktopHost: { top: 12, right: 16, width: DESKTOP_WIDTH, maxWidth: '60%' },
  glassWrap: {
    borderRadius: 22,
    overflow: 'hidden',
  },
  glassFallback: {
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  pressed: { opacity: 0.8 },
  badgeCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(52, 211, 153, 0.16)',
  },
  badgeCircleNeedsInput: {
    backgroundColor: 'rgba(251, 191, 36, 0.2)',
  },
  badgeMark: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  textCol: { flex: 1, gap: 2, minWidth: 0 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  chip: {
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
    backgroundColor: colors.yellow,
    color: colors.canvas,
    fontSize: 10.5,
    fontWeight: '700',
  },
  title: { flex: 1, color: colors.ink, fontSize: 14, fontWeight: '700' },
  subtitle: { color: colors.inkDim, fontSize: 12, fontWeight: '500' },
  body: { color: colors.muted, fontSize: 12.5, lineHeight: 17 },
  chevron: { color: colors.muted, fontSize: 18, fontWeight: '600' },
});

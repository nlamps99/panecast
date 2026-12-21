import { useEffect, useRef, useState } from 'react';
import { router } from 'expo-router';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Alert } from '../../platform/alert';
import Swipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { inboxTarget } from '../../session/inboxRouting';
import { isPending, type InboxItem } from '../../session/inboxStore';
import { notifications } from '../../notifications/instance';
import { useMachine, useStore } from '../../state/hooks';
import { openSurface } from '../../state/navigation';
import { Icon } from '../../ui/Icon';
import { colors } from '../../ui/theme';
import { StatusBarScrim } from '../../ui/StatusBarScrim';
import { contextMenuProps, useContextMenu } from '../../ui/ContextMenu';
import { desktopBridge } from '../../platform/desktop';

type Filter = 'all' | 'unread' | 'pending' | 'resolved';

type OpenRow = { id: string; methods: SwipeableMethods };

/**
 * Notifications from cmux (a task finished, an agent waits for an answer).
 * Tapping one opens its terminal; swiping it left (or a long press) shows 删除.
 * On the desktop a right click opens the row's menu instead.
 */
export default function InboxScreen() {
  const insets = useSafeAreaInsets();
  const machine = useMachine();
  const { items, unread, pending, sync } = useStore(machine.inbox);
  const { workspaces, surfaces } = useStore(machine.workspaces);
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const openRow = useRef<OpenRow | null>(null);
  const desktop = desktopBridge() !== null;
  const rowMenu = useContextMenu();

  const shown = items.filter((item) => filter === 'unread' ? !item.read : filter === 'pending' ? isPending(item) : filter === 'resolved' ? Boolean(item.resolvedAt) : true);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try { await action(); } catch (failure) { setError(failure instanceof Error ? failure.message : '操作失败，请重试'); }
  };
  const remove = (item: InboxItem) => void run(async () => { await notifications.cancelReminder(item.reminderId); machine.inbox.remove(item.id); });
  const resolve = (item: InboxItem) => void run(async () => { await notifications.cancelReminder(item.reminderId); machine.inbox.resolve(item.id, !item.resolvedAt); });
  const snooze = (item: InboxItem) => void run(async () => {
    const id = await notifications.remindLater(item, machine.computer?.id ?? 'demo');
    machine.inbox.snooze(item.id, Date.now() + 15 * 60_000, id);
  });

  const open = (item: InboxItem) => {
    if (item.sourceId && item.threadId) {
      machine.inbox.markRead(item.id);
      router.navigate({ pathname: '/sources', params: { sourceId: item.sourceId, threadId: item.threadId } });
      return;
    }
    const target = inboxTarget(item, surfaces);
    if (target) { machine.inbox.markRead(item.id); openSurface(machine, target.workspaceId, target.surfaceId); }
    else setError('暂时找不到对应终端，可能已经关闭或还没连接。通知已保留。');
  };

  const rowOpened = (id: string, methods: SwipeableMethods) => {
    if (openRow.current && openRow.current.id !== id) openRow.current.methods.close();
    openRow.current = { id, methods };
  };

  const closeOpenRow = () => {
    openRow.current?.methods.close();
    openRow.current = null;
  };

  const header = (
    <View style={styles.headerBlock}>
      <View style={styles.header}>
        <Text style={styles.title}>收件箱</Text>
        <View style={styles.actions}>
          {unread > 0 ? (
            <Pressable onPress={() => machine.inbox.markAllRead()} style={styles.action} hitSlop={{ top: 4, bottom: 4 }} accessibilityRole="button">
              <Text style={styles.actionText}>全部已读</Text>
            </Pressable>
          ) : null}
          {items.length > 0 ? (
            <Pressable
              onPress={() => confirmClear(() => void run(async () => {
                await Promise.all(items.map((item) => notifications.cancelReminder(item.reminderId)));
                machine.inbox.clear();
              }))}
              style={styles.action} hitSlop={{ top: 4, bottom: 4 }}
              accessibilityRole="button"
            >
              <Text style={[styles.actionText, styles.danger]}>清空</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      <View style={styles.filters} accessibilityRole="tablist">
        <FilterChip label={`待处理 ${pending}`} active={filter === 'pending'} onPress={() => setFilter('pending')} />
        <FilterChip label={`全部 ${items.length}`} active={filter === 'all'} onPress={() => setFilter('all')} />
        <FilterChip label={`未读 ${unread}`} active={filter === 'unread'} onPress={() => setFilter('unread')} />
        <FilterChip label="已处理" active={filter === 'resolved'} onPress={() => setFilter('resolved')} />
      </View>
      <Text style={styles.note}>
        点按返回对应终端，处理完后标记「已处理」。也可以稍后提醒；阅读通知不会改变处理状态。
      </Text>
      {error ? <Text style={[styles.note, styles.danger]}>{error}</Text> : null}
      {sync ? <Pressable onPress={() => void machine.inbox.sync()} disabled={sync.status === 'syncing'} accessibilityRole="button" hitSlop={{ top: 10, bottom: 10 }}><Text style={[styles.note, (sync.status === 'error' || sync.gap) && styles.danger]}>
        {sync.status === 'syncing' ? '正在补齐离线通知…' : sync.message ?? (sync.status === 'ready' ? '离线通知已同步 · 点按刷新' : '点按同步离线通知')}
      </Text></Pressable> : null}
    </View>
  );

  return (
    <View style={styles.screen}>
    <FlatList
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + 12, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 },
      ]}
      data={shown}
      extraData={workspaces}
      keyExtractor={(item) => item.id}
      ListHeaderComponent={header}
      ItemSeparatorComponent={Separator}
      ListEmptyComponent={
        <View style={styles.empty}>
          <View style={styles.emptyBadge}>
            <Icon name="inbox" size={22} color={colors.muted} />
          </View>
          <Text style={styles.emptyTitle}>
            {filter === 'pending' ? '没有待处理事项' : filter === 'resolved' ? '还没有已处理事项' : filter === 'unread' && items.length > 0 ? '没有未读通知' : '还没有通知'}
          </Text>
          <Text style={styles.emptySubtitle}>当任务完成或代理等待确认时，提醒会出现在这里。</Text>
        </View>
      }
      onScrollBeginDrag={closeOpenRow}
      renderItem={({ item }) => (
        <InboxRow
          item={item}
          now={now}
          workspaceTitle={workspaces.find((w) => w.id === item.workspaceId)?.title ?? null}
          onOpen={() => open(item)}
          onDelete={() => remove(item)}
          onResolve={() => resolve(item)}
          onSnooze={() => snooze(item)}
          onMarkRead={() => machine.inbox.markRead(item.id)}
          onSwipeOpen={rowOpened}
          menuProps={desktop ? contextMenuProps((point) => rowMenu.open(point, [
            ...(item.read ? [] : [{ label: '标为已读', onPress: () => machine.inbox.markRead(item.id) }]),
            ...(item.needsInput ? [{ label: item.resolvedAt ? '重新打开' : '标为已处理', onPress: () => resolve(item) }] : []),
            'separator',
            { label: '删除', destructive: true, onPress: () => remove(item) },
          ])) : undefined}
        />
      )}
    />
    {rowMenu.element}
    <StatusBarScrim />
    </View>
  );
}

function InboxRow({
  item,
  now,
  workspaceTitle,
  onOpen,
  onDelete,
  onMarkRead,
  onResolve,
  onSnooze,
  onSwipeOpen,
  menuProps,
}: {
  item: InboxItem;
  now: number;
  workspaceTitle: string | null;
  onOpen: () => void;
  onDelete: () => void;
  onMarkRead: () => void;
  onResolve: () => void;
  onSnooze: () => void;
  onSwipeOpen: (id: string, methods: SwipeableMethods) => void;
  /** Desktop: the row's right-click menu (`contextMenuProps`). */
  menuProps?: object;
}) {
  const swipeable = useRef<SwipeableMethods>(null);
  const subtitle = item.subtitle ?? workspaceTitle;
  const body = item.body && item.body !== item.title ? item.body : null;

  const accessibilityActions = [
    { name: 'delete', label: '删除' },
    ...(item.read ? [] : [{ name: 'markRead', label: '标为已读' }]),
  ];

  return (
    <Swipeable
      ref={swipeable}
      friction={1.5}
      rightThreshold={40}
      overshootRight={false}
      containerStyle={styles.rowContainer}
      onSwipeableWillOpen={() => {
        if (swipeable.current) onSwipeOpen(item.id, swipeable.current);
      }}
      renderRightActions={() => (
        <Pressable onPress={onDelete} style={styles.deleteAction} accessibilityRole="button" accessibilityLabel="删除这条通知">
          <Text style={styles.deleteText}>删除</Text>
        </Pressable>
      )}
    >
      <Pressable
        {...menuProps}
        onPress={onOpen}
        onLongPress={() => swipeable.current?.openRight()}
        style={({ pressed }) => [styles.item, isPending(item) && styles.itemNeedsInput, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={[item.read ? null : '未读', item.resolvedAt ? '已处理' : item.needsInput ? '待回应' : null, item.title, subtitle, body]
          .filter(Boolean)
          .join('，')}
        accessibilityActions={accessibilityActions}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'delete') onDelete();
          if (event.nativeEvent.actionName === 'markRead') onMarkRead();
        }}
      >
        <View
          style={[
            styles.leadingAvatar,
            isPending(item) ? styles.avatarPending : item.resolvedAt ? styles.avatarResolved : !item.read ? styles.avatarUnread : undefined,
          ]}
        >
          {item.resolvedAt ? (
            <Icon name="check" size={14} color={colors.green} />
          ) : item.needsInput ? (
            <Text style={styles.avatarQuestion}>?</Text>
          ) : (
            <Icon name="bell" size={14} color={item.read ? colors.muted : colors.blue} />
          )}
        </View>
        <View style={styles.itemText}>
          <View style={styles.itemTop}>
            {!item.read ? <View style={[styles.unreadDot, item.needsInput && styles.unreadDotNeedsInput]} /> : null}
            {item.resolvedAt ? <Text style={styles.handled}>已处理</Text> : item.needsInput ? <Text style={styles.chip}>待回应</Text> : null}
            <Text style={[styles.itemTitle, item.read && styles.itemTitleRead]} numberOfLines={1}>
              {item.title}
            </Text>
            <Text style={styles.time}>{formatTime(item.at)}</Text>
          </View>
          {subtitle ? (
            <Text style={styles.itemSubtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
          {body ? (
            <Text style={styles.itemBody} numberOfLines={3}>
              {body}
            </Text>
          ) : null}
          {item.snoozedUntil && item.snoozedUntil > now ? <Text style={styles.note}>{formatTime(item.snoozedUntil)} 再提醒</Text> : null}
          {item.needsInput ? <View style={styles.rowActions}>
            <Pressable style={({ pressed }) => [styles.rowActionPill, !item.resolvedAt && styles.rowActionPrimary, pressed && styles.pillPressed]} hitSlop={{ top: 4, bottom: 4 }} onPress={(event) => { event.stopPropagation(); onResolve(); }} accessibilityRole="button"><Text style={[styles.rowActionText, !item.resolvedAt && styles.rowActionTextPrimary]}>{item.resolvedAt ? '重新打开' : '标为已处理'}</Text></Pressable>
            {!item.resolvedAt ? <Pressable style={({ pressed }) => [styles.rowActionPill, pressed && styles.pillPressed]} hitSlop={{ top: 4, bottom: 4 }} onPress={(event) => { event.stopPropagation(); onSnooze(); }} accessibilityRole="button"><Text style={styles.rowActionText}>15 分钟后提醒</Text></Pressable> : null}
          </View> : null}
        </View>
      </Pressable>
    </Swipeable>
  );
}

function FilterChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.filter, active && styles.filterActive]}
      hitSlop={{ top: 6, bottom: 6 }}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
    >
      <Text style={[styles.filterText, active && styles.filterTextActive]}>{label}</Text>
    </Pressable>
  );
}

function Separator() {
  return <View style={styles.separator} />;
}

/** Native confirm sheet; the browser's `confirm` on the web, where `Alert` does nothing. */
function confirmClear(onConfirm: () => void) {
  if (Platform.OS === 'web') {
    if (globalThis.confirm?.('清空收件箱里的全部通知？')) onConfirm();
    return;
  }
  Alert.alert('清空收件箱？', '这台电脑的全部通知都会删除。', [
    { text: '取消', style: 'cancel' },
    { text: '清空', style: 'destructive', onPress: onConfirm },
  ]);
}

function formatTime(at: number): string {
  const date = new Date(at);
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (date.toDateString() === now.toDateString()) return `${hh}:${mm}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { paddingBottom: 28 },
  headerBlock: { gap: 12, marginBottom: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { color: colors.ink, fontSize: 30, fontWeight: '700', letterSpacing: -0.5 },
  actions: { flexDirection: 'row', gap: 8 },
  action: {
    paddingHorizontal: 13,
    height: 34,
    justifyContent: 'center',
    borderRadius: 17,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  actionText: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  danger: { color: colors.red },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  rowActionPill: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  rowActionPrimary: {
    backgroundColor: colors.ink,
    borderColor: colors.ink,
  },
  rowActionText: { color: colors.inkDim, fontSize: 12.5, fontWeight: '600' },
  rowActionTextPrimary: { color: colors.canvas, fontWeight: '700' },
  pillPressed: { opacity: 0.72 },
  handled: {
    color: colors.green,
    fontSize: 10.5,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
    backgroundColor: 'rgba(52, 211, 153, 0.14)',
    overflow: 'hidden',
  },
  filter: {
    paddingHorizontal: 13,
    height: 34,
    justifyContent: 'center',
    borderRadius: 17,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  filterActive: { backgroundColor: colors.ink, borderColor: colors.ink },
  filterText: { color: colors.inkDim, fontSize: 13, fontWeight: '500' },
  filterTextActive: { color: colors.canvas, fontWeight: '700' },
  note: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 56 },
  emptyBadge: {
    width: 52,
    height: 52,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    marginBottom: 4,
  },
  emptyTitle: { color: colors.inkDim, fontSize: 16, fontWeight: '600' },
  emptySubtitle: { color: colors.muted, fontSize: 13, textAlign: 'center' },
  separator: { height: 10 },
  // Clips the 删除 panel to the card's corners.
  rowContainer: { borderRadius: 18, overflow: 'hidden' },
  deleteAction: { width: 84, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.red },
  deleteText: { color: colors.canvas, fontSize: 14.5, fontWeight: '700' },
  item: {
    flexDirection: 'row',
    gap: 12,
    padding: 14,
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  itemNeedsInput: { borderColor: 'rgba(251, 191, 36, 0.4)' },
  pressed: { backgroundColor: colors.surfaceRaised },
  leadingAvatar: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
  },
  avatarPending: { backgroundColor: 'rgba(251, 191, 36, 0.18)' },
  avatarResolved: { backgroundColor: 'rgba(52, 211, 153, 0.14)' },
  avatarUnread: { backgroundColor: 'rgba(96, 165, 250, 0.15)' },
  avatarQuestion: { color: colors.yellow, fontSize: 16, fontWeight: '700' },
  unreadDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.blue },
  unreadDotNeedsInput: { backgroundColor: colors.yellow },
  itemText: { flex: 1, gap: 4, minWidth: 0 },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  chip: {
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
    backgroundColor: 'rgba(251, 191, 36, 0.18)',
    color: colors.yellow,
    fontSize: 10.5,
    fontWeight: '700',
  },
  itemTitle: { flex: 1, color: colors.ink, fontSize: 15, fontWeight: '600', letterSpacing: -0.1 },
  itemTitleRead: { color: colors.inkDim, fontWeight: '500' },
  time: { color: colors.muted, fontSize: 11.5 },
  itemSubtitle: { color: colors.muted, fontSize: 12, fontWeight: '500' },
  itemBody: { color: colors.inkDim, fontSize: 13.5, lineHeight: 19 },
});

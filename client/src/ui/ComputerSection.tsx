import { useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { attentionEntries, attentionMarks, terminalKey } from '../session/attention';
import type { WorkspaceInfo } from '../session/surfaces';
import { activityKey, type ActivityState } from '../session/terminalActivity';
import { actionErrorText, workspaceActionsFor, type WorkspaceActionsState } from '../session/workspaceActions';
import type { WorkspaceState } from '../session/workspaceStore';
import { appStore, type InboxWatch } from '../state/appStore';
import type { StoredComputer } from '../state/computers';
import { useConnectionStatus } from '../state/hooks';
import { openOnComputer } from '../state/navigation';
import { setPrefs, usePrefs } from '../state/prefs';
import { useSessionMemory } from '../state/sessionMemory';
import { contextMenuProps, hoverTitle, useContextMenu } from './ContextMenu';
import { workspaceMenuItems } from './desktopMenus';
import { WindowChips } from './WindowChips';
import { NameDialog } from './NameDialog';
import { sidebarWorkspaces } from './sidebarModel';
import { statusColor } from './status';
import { attentionText, TerminalActivityBadge } from './TerminalActivityBadge';
import { colors } from './theme';

/**
 * The desktop sidebar with several computers: one section per computer, in
 * the order they were paired, so nothing moves when another one is opened.
 * The selected computer's section is the sidebar's own list; the others come
 * from their watch connections (state/appStore), shown from the cache first.
 * A terminal of another computer opens with one click: that computer
 * becomes the selected one in the background, over the connection it
 * already has. A right click on another computer's workspace renames, pins
 * or closes it there, over the same connection.
 */
export function useFoldedComputer(computerId: string): [boolean, () => void] {
  const { desktopFoldedComputers } = usePrefs();
  const folded = desktopFoldedComputers.includes(computerId);
  // Computers removed since are dropped here, so the saved list never fills up.
  const toggle = () => {
    const known = new Set(appStore.getState().computers.computers.map((computer) => computer.id));
    const kept = desktopFoldedComputers.filter((id) => id !== computerId && known.has(id));
    setPrefs({ desktopFoldedComputers: folded ? kept : [...kept, computerId] });
  };
  return [folded, toggle];
}

/** A computer's heading: fold arrow, status dot and name, then what waits there. */
export function ComputerHeading({ computer, color, note, folded, current, onToggle }: {
  computer: StoredComputer; color: string; note?: string; folded: boolean; current: boolean; onToggle(): void;
}) {
  return <Pressable ref={hoverTitle(folded ? '展开' : '收起')} onPress={onToggle} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.heading, hovered && styles.hovered]}
    accessibilityRole="button" accessibilityState={{ expanded: !folded }} accessibilityLabel={`${computer.name}${current ? '（当前）' : ''}${note ? `，${note}` : ''}`} testID={`computer-section-${computer.id}`}>
    <Text style={styles.fold}>{folded ? '▸' : '▾'}</Text>
    <View style={[styles.dot, { backgroundColor: color }]} />
    <Text style={[styles.name, current && styles.current]} numberOfLines={1}>{computer.name}</Text>
    {note ? <Text style={styles.note} numberOfLines={1}>{note}</Text> : null}
  </Pressable>;
}

const NO_ACTIVITY: ActivityState = {};
const subscribeNone = () => () => {};
const IDLE_ACTIONS: WorkspaceActionsState = { creating: false, pending: {}, error: null };
const idleActions = () => IDLE_ACTIONS;
/** Another computer has no terminal open here, so its actions have none to let go of. */
const NO_SESSION = { getState: () => ({ target: null }), setTarget() {} };

/** Another computer's section, from its watch; a shared window (no watch) opens on a click. */
export function OtherComputerSection({ computer, watch, query, onError }: { computer: StoredComputer; watch: InboxWatch | undefined; query: string; onError(message: string): void }) {
  const [folded, toggle] = useFoldedComputer(computer.id);
  const status = useConnectionStatus(watch?.channel ?? null);
  const listing = useSyncExternalStore(watch?.workspaces?.subscribe ?? subscribeNone, watch?.workspaces?.getState ?? emptyListing, emptyListing);
  const activity = useSyncExternalStore(watch?.activity.subscribe ?? subscribeNone, watch?.activity.getState ?? (() => NO_ACTIVITY), () => NO_ACTIVITY);
  const inbox = useSyncExternalStore(watch?.inbox.subscribe ?? subscribeNone, watch?.inbox.getState ?? emptyInbox, emptyInbox);
  const memory = useSessionMemory(computer.id);
  const [opening, setOpening] = useState<string | null>(null);
  const menu = useContextMenu();
  const [renaming, setRenaming] = useState<{ key: number; open: boolean; workspace: WorkspaceInfo } | null>(null);
  // Rename and close go to this computer over its watch connection, and refresh its list.
  const deps = watch?.workspaces ? { channel: watch.channel, workspaces: watch.workspaces, session: NO_SESSION } : null;
  const actions = deps ? workspaceActionsFor(deps) : null;
  const actionState = useSyncExternalStore(actions?.subscribe ?? subscribeNone, actions?.getState ?? idleActions, idleActions);
  const marks = attentionMarks(attentionEntries({ computerId: computer.id, items: inbox.items, activity, terminals: [] }));
  const shown = sidebarWorkspaces(listing.workspaces, listing.surfaces, memory.pinned, memory.order, query);
  const running = Object.values(activity).filter((entry) => entry?.status === 'running').length;
  const waiting = marks.terminals.size;
  const busy = [running ? `${running} 个运行中` : '', waiting ? `${waiting} 个待看` : ''].filter(Boolean).join(' · ');
  const note = !watch ? (computer.share ? '分享窗口' : '') : status.state !== 'open' && !listing.loaded ? '连接中…'
    : busy || (listing.loaded ? `${listing.workspaces.length} 个工作区` : '');
  // openOnComputer reads the ids and the cmux window; `at` is not used for opening.
  const open = (workspace: { id: string; title: string }, surface: { id: string; title: string }) => {
    setOpening(surface.id);
    void openOnComputer(computer.id, { workspaceId: workspace.id, surfaceId: surface.id, windowId: listing.selectedWindowId, title: surface.title, workspaceTitle: workspace.title, at: 0 })
      .catch((error: unknown) => onError(error instanceof Error ? error.message : String(error)))
      .finally(() => setOpening(null));
  };
  if (!watch) {
    // A shared window keeps one connection, the selected one's: a click switches to it.
    return <View style={styles.section}>
      <ComputerHeading computer={computer} color={colors.muted} note={note} folded current={false} onToggle={() => void appStore.select(computer.id)} />
    </View>;
  }
  return <View style={styles.section}>
    <ComputerHeading computer={computer} color={statusColor(status)} note={note} folded={folded} current={false} onToggle={toggle} />
    {actionState.error ? <Text style={styles.error}>{actionErrorText(actionState.error)}</Text> : null}
    {folded ? null : <View style={styles.list}>
      <WindowChips wrap windows={listing.windows} selectedId={listing.selectedWindowId} activity={activity}
        onSelect={(windowId) => void watch.workspaces?.selectWindow(windowId)} />
      {listing.error ? <Text style={styles.error}>{listing.error}</Text> : null}
      {shown.map((workspace) => <View key={workspace.id} style={styles.group}>
        <View style={styles.row} {...(deps ? contextMenuProps((point) => menu.open(point, workspaceMenuItems({
          deps, workspace, connected: status.state === 'open', busy: Boolean(actionState.pending[workspace.id]), onError, computerId: computer.id,
          pinned: memory.pinned.includes(workspace.id), onRename: () => setRenaming((r) => ({ key: (r?.key ?? 0) + 1, open: true, workspace })),
        }))) : {})}>
          <Text numberOfLines={1} style={styles.workspace} ref={hoverTitle(workspace.title)}>{workspace.title}</Text>
          {marks.workspaces.has(workspace.id) ? <TerminalActivityBadge attention={marks.workspaces.get(workspace.id)} /> : null}
          {memory.pinned.includes(workspace.id) ? <Text style={styles.pinned}>★</Text> : null}
        </View>
        {(listing.surfaces[workspace.id] ?? []).map((surface) => {
          const entry = activity[activityKey({ workspaceId: workspace.id, surfaceId: surface.id })];
          const mark = marks.terminals.get(terminalKey(workspace.id, surface.id));
          const value = attentionText(mark, entry?.status === 'running');
          return <Pressable key={surface.id} ref={hoverTitle(`${surface.title}（${computer.name}）`)} onPress={() => open(workspace, surface)} disabled={opening !== null}
            style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.surface, hovered && styles.hovered, opening === surface.id && styles.opening]}
            accessibilityRole="button" accessibilityLabel={`${surface.title}，${computer.name}`} accessibilityValue={value ? { text: value } : undefined}>
            <TerminalActivityBadge activity={entry} attention={mark} />
            <Text numberOfLines={2} style={styles.surfaceText}>{surface.title}</Text>
          </Pressable>;
        })}
      </View>)}
      {!shown.length ? <Text style={styles.hint}>{!listing.loaded ? (status.state === 'open' ? '正在读取…' : '还没连上这台电脑') : query ? '没有匹配的工作区' : '没有工作区'}</Text> : null}
    </View>}
    {menu.element}
    {renaming ? <NameDialog key={renaming.key} visible={renaming.open} title="重命名工作区" message={`在「${computer.name}」上。`} initialValue={renaming.workspace.title} confirmLabel="重命名"
      placeholder="工作区名称" onCancel={() => setRenaming((r) => (r ? { ...r, open: false } : r))}
      onSubmit={(title) => { setRenaming((r) => (r ? { ...r, open: false } : r)); void actions?.rename(renaming.workspace.id, title); }} /> : null}
  </View>;
}

const EMPTY_LISTING = { workspaces: [], surfaces: {}, windows: [], selectedWindowId: null, known: { workspaces: {}, surfaces: {} }, loading: false, loaded: false, error: null } as unknown as WorkspaceState;
const emptyListing = () => EMPTY_LISTING;
const EMPTY_INBOX = { items: [] } as never;
const emptyInbox = () => EMPTY_INBOX;

const styles = StyleSheet.create({
  section: { gap: 12 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, paddingHorizontal: 6, borderRadius: 10 },
  hovered: { backgroundColor: colors.surfaceRaised },
  fold: { width: 12, color: colors.inkDim, fontSize: 13 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  name: { flexShrink: 1, color: colors.inkDim, fontSize: 12.5, fontWeight: '700', letterSpacing: 0.2 },
  current: { color: colors.ink },
  note: { flex: 1, color: colors.muted, fontSize: 11, textAlign: 'right' },
  list: { gap: 12 },
  group: { gap: 4 },
  // As tall as the selected computer's rows, which carry the pin and close buttons.
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36 },
  workspace: { flex: 1, color: colors.ink, fontSize: 14, fontWeight: '700' },
  pinned: { color: colors.yellow, fontSize: 13, paddingHorizontal: 8 },
  surface: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 12 },
  opening: { opacity: 0.6 },
  surfaceText: { flex: 1, color: colors.inkDim, fontSize: 13, fontWeight: '500' },
  hint: { color: colors.muted, fontSize: 13 },
  error: { color: colors.red, fontSize: 12 },
});

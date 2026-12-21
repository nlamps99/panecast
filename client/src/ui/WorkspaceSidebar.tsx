import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useAppState, useConnectionStatus, useMachine, useStore, useWatchedInboxes } from '../state/hooks';
import { confirmClose } from '../platform/confirm';
import { desktopBridge } from '../platform/desktop';
import { requestTerminalClose, requestWorkspaceClose } from '../session/closeRequests';
import { canCloseTerminal, canManage, surfaceKindBadge, windowLabel, type WorkspaceInfo } from '../session/surfaces';
import { SurfaceActions } from '../session/surfaceActions';
import { actionErrorText, workspaceActionsFor } from '../session/workspaceActions';
import { describeError } from '../session/terminalSession';
import { openSurface } from '../state/navigation';
import { sessionMemory, useSessionMemory } from '../state/sessionMemory';
import { ComputerBar } from './ComputerBar';
import { ComputerHeading, OtherComputerSection, useFoldedComputer } from './ComputerSection';
import { statusColor } from './status';
import { ConnectionNotice } from './ConnectionNotice';
import { contextMenuProps, hoverTitle, useContextMenu } from './ContextMenu';
import { onDesktopCommand, setSidebarQuery, shortcutLabel, useSidebarState } from './desktopShell';
import { terminalMenuItems, workspaceMenuItems } from './desktopMenus';
import { Icon } from './Icon';
import { NameDialog } from './NameDialog';
import { groupWorkspaceSections, resolveGroupColor, setWorkspaceGroupFold, sidebarEmptyText, sidebarWorkspaces, useWorkspaceGroupFolds } from './sidebarModel';
import { WindowChips } from './WindowChips';
import { colors } from './theme';
import { activityKey } from '../session/terminalActivity';
import { attentionText, TerminalActivityBadge, useTerminalActivity } from './TerminalActivityBadge';
import { attentionEntries, attentionMarks, terminalKey } from '../session/attention';
import { useTerminalRename } from './useTerminalRename';
import { CloseButton } from './CloseButton';
import { moveWorkspace } from '../state/workspaceOrder';
import type { PointerLike } from './fileDrag';
import { pressWorkspace, workspaceRowProps } from './workspaceDrag';

/** The name prompt, remounted (`key`) per opening; `open` false while it fades out. */
type Dialog = { key: number; open: boolean } & ({ kind: 'create' } | { kind: 'rename'; workspace: WorkspaceInfo });

/**
 * Workspaces and their terminals beside the terminal: the desktop window's
 * left column, and the iPad's. Rows keep their place: pinned first, then the
 * sidebar's own order (state/workspaceOrder.ts), where a workspace moves only
 * when it is dragged or one of its terminals finishes a turn; a running
 * terminal only shows its spinner. The terminals keep the computer's order.
 *
 * On the desktop the header adds 新建工作区 (⌘N), a workspace's header drags
 * it to another place, and a right click on a workspace or a terminal opens
 * its menu (rename, pin, new terminal, close).
 */
export function WorkspaceSidebar() {
  const machine = useMachine();
  const activity = useTerminalActivity(machine);
  const status = useConnectionStatus(machine.channel);
  const connected = status.state === 'open';
  const desktop = desktopBridge() !== null;
  const terminalActions = useMemo(() => new SurfaceActions(machine), [machine]);
  const terminalActionState = useStore(terminalActions);
  const workspaceActions = workspaceActionsFor(machine);
  const workspaceActionState = useStore(workspaceActions);
  const [closeError, setCloseError] = useState<string | null>(null);
  const { workspaces, surfaces, windows, selectedWindowId, loaded, error } = useStore(machine.workspaces);
  const { target } = useStore(machine.session);
  const { pendingByWorkspace, items } = useStore(machine.inbox);
  const id = machine.computer?.id ?? 'demo';
  const memory = useSessionMemory(id);
  // Questions and new results by terminal (session/attention.ts); opening a terminal clears its mark.
  const marks = attentionMarks(attentionEntries({ computerId: id, items, activity, terminals: [] }));
  const { query } = useSidebarState();
  // Several computers on the desktop: every one listed, each under its name (ComputerSection).
  const { computers } = useAppState();
  const watches = useWatchedInboxes();
  const allComputers = desktop && computers.computers.length > 1 && machine.computer ? computers.computers : null;
  const [currentFolded, toggleCurrent] = useFoldedComputer(id);
  const shown = sidebarWorkspaces(workspaces, surfaces, memory.pinned, memory.order, query);
  const groupFolds = useWorkspaceGroupFolds(id);
  const sections = groupWorkspaceSections(shown, memory.pinned, groupFolds, Boolean(query.trim()));
  const empty = sidebarEmptyText({ status, loaded, total: workspaces.length, shown: shown.length });
  const menu = useContextMenu();
  const terminalRename = useTerminalRename(machine);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const selectedWindow = windows.length > 1 ? windows.find((w) => w.id === selectedWindowId) : undefined;
  const canCreate = connected && !workspaceActionState.creating && canManage(windows.find((w) => w.id === selectedWindowId));
  const busy = (workspaceId: string) => Boolean(workspaceActionState.pending[workspaceId]) || terminalActionState.running !== null;
  const showError = (message: string) => setCloseError(message);
  // Workspaces seen for the first time are written down at the bottom; cmux moving them later changes nothing here.
  useEffect(() => { if (workspaces.length) sessionMemory.adopt(id, workspaces); }, [id, workspaces, memory.order]);
  const dropWorkspace = (moved: string, before: string | null) => {
    const full = sidebarWorkspaces(workspaces, surfaces, memory.pinned, memory.order).map((w) => w.id);
    sessionMemory.arrange(id, moveWorkspace(full, memory.pinned, moved, before));
  };

  const openCreate = () => setDialog((d) => ({ key: (d?.key ?? 0) + 1, open: true, kind: 'create' }));
  const openRename = (workspace: WorkspaceInfo) => setDialog((d) => ({ key: (d?.key ?? 0) + 1, open: true, kind: 'rename', workspace }));
  const dismissDialog = () => setDialog((d) => (d ? { ...d, open: false } : d));
  // ⌘N and 文件 › 新建工作区.
  useEffect(() => onDesktopCommand((command) => {
    if (command.kind === 'newWorkspace' && canCreate) setDialog((d) => ({ key: (d?.key ?? 0) + 1, open: true, kind: 'create' }));
  }), [canCreate]);
  // The desktop opens the new workspace's terminal, as cmux does on the Mac.
  const create = async (title: string) => {
    const before = new Set(machine.workspaces.getState().workspaces.map((w) => w.id));
    if (!await workspaceActions.create(title)) return;
    const state = machine.workspaces.getState();
    const added = state.workspaces.filter((w) => !before.has(w.id));
    const created = added.find((w) => w.title === title) ?? (added.length === 1 ? added[0] : undefined);
    const first = created ? (state.surfaces[created.id] ?? [])[0] : undefined;
    if (created && first) openSurface(machine, created.id, first.id);
  };

  const [refreshing, setRefreshing] = useState(false);
  const refreshWindows = async () => {
    setRefreshing(true);
    try {
      await Promise.all([machine.workspaces.refresh(), ...watches.map((watch) => watch.workspaces?.refresh())]);
    } finally {
      setRefreshing(false);
    }
  };
  const newLabel = `新建工作区（${shortcutLabel('N')}）`;
  return <View style={styles.sidebar}>
    <View style={styles.controls}>
    <View style={styles.header}>
      <View style={styles.titleRow}>
        <Text style={[styles.title, desktop && styles.desktopTitle]}>工作区</Text>
        {desktop ? <Pressable ref={hoverTitle('刷新所有电脑的窗口和工作区')} disabled={refreshing}
          accessibilityRole="button" accessibilityLabel="刷新窗口和工作区" accessibilityState={{ busy: refreshing }}
          onPress={() => void refreshWindows()}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.refresh, (hovered || pressed) && styles.hovered]}>
          {refreshing ? <ActivityIndicator size="small" color={colors.green} /> : <Text style={styles.refreshText}>刷新</Text>}
        </Pressable> : null}
        {desktop ? <Pressable ref={hoverTitle(newLabel)} onPress={openCreate} disabled={!canCreate} accessibilityRole="button" accessibilityLabel="新建工作区"
          accessibilityState={{ disabled: !canCreate, busy: workspaceActionState.creating }}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.add, (hovered || pressed) && canCreate && styles.hovered, !canCreate && !workspaceActionState.creating && styles.dimmed]}>
          {workspaceActionState.creating ? <ActivityIndicator size="small" color={colors.green} /> : <Icon name="add" size={16} color={colors.green} />}
        </Pressable> : null}
      </View>
      <ComputerBar />
      <ConnectionNotice />
    </View>
    {!desktop ? <WindowChips windows={windows} selectedId={selectedWindowId} activity={activity} onSelect={(windowId) => void machine.workspaces.selectWindow(windowId)} /> : null}
    <TextInput style={styles.search} placeholder="筛选工作区或终端" placeholderTextColor={colors.muted} defaultValue={query} onChangeText={setSidebarQuery} autoCorrect={false} autoCapitalize="none" accessibilityLabel="筛选侧栏工作区" />
    {error ? <Text style={styles.error}>{error}</Text> : null}
    {closeError || terminalActionState.error || workspaceActionState.error ? <Text style={styles.error}>{closeError ?? terminalActionState.error ?? (workspaceActionState.error ? actionErrorText(workspaceActionState.error) : '')}</Text> : null}
    </View>
    <ScrollView style={styles.scroller} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list}>
      {(allComputers ?? [null]).map((computer) => computer && computer.id !== id
        ? <OtherComputerSection key={computer.id} computer={computer} watch={watches.find((watch) => watch.computer.id === computer.id)} query={query} onError={showError} />
        : <View key={computer?.id ?? 'current'} style={styles.computer}>
      {computer ? <ComputerHeading computer={computer} color={statusColor(status)} folded={currentFolded} current onToggle={toggleCurrent}
        note={workspaces.length ? `${workspaces.length} 个工作区` : undefined} /> : null}
      {desktop && (!computer || !currentFolded) ? <WindowChips wrap windows={windows} selectedId={selectedWindowId} activity={activity}
        onSelect={(windowId) => void machine.workspaces.selectWindow(windowId)} /> : null}
      {computer && currentFolded ? null : sections.map((section) => (
        <View key={section.key} style={styles.sectionBlock}>
          {section.kind === 'group' ? (
            <Pressable
              onPress={() => setWorkspaceGroupFold(id, section.groupId, !section.collapsed)}
              style={({ pressed }) => [styles.groupHeading, pressed && styles.hovered]}
              accessibilityRole="button"
              accessibilityState={{ expanded: !section.collapsed }}
              accessibilityLabel={`工作区分组 ${section.title}`}
            >
              <View style={[styles.groupDot, { backgroundColor: resolveGroupColor(section.color) }]} />
              <Text style={styles.groupChevron}>{section.collapsed ? '▸' : '▾'}</Text>
              <Text numberOfLines={1} style={styles.groupHeadingText}>{section.title}</Text>
              <Text style={styles.groupCount}>{section.totalCount}</Text>
            </Pressable>
          ) : null}
          {section.workspaces.map((workspace) => {
        const pinned = memory.pinned.includes(workspace.id) || workspace.pinned === true;
        const list = surfaces[workspace.id] ?? [];
        const common = { deps: machine, workspace, connected, busy: busy(workspace.id), onError: showError };
        const workspaceMenu = desktop ? contextMenuProps((point) => {
          setCloseError(null);
          menu.open(point, workspaceMenuItems({ ...common, computerId: id, pinned, onRename: () => openRename(workspace) }));
        }) : {};
        const group = pinned ? 'pinned' as const : 'rest' as const;
        const drag = desktop ? pointerDown((event) => pressWorkspace(event, { id: workspace.id, label: workspace.title, group, onDrop: (before) => dropWorkspace(workspace.id, before) })) : {};
        return <View key={workspace.id} style={styles.group} {...(desktop ? workspaceRowProps(workspace.id, group) : {})}>
          <View style={styles.row} {...workspaceMenu} {...drag}>
            <Text ref={desktop ? hoverTitle(workspace.title) : undefined} numberOfLines={1} style={styles.workspace}>{workspace.title}</Text>
            {marks.workspaces.has(workspace.id) ? <TerminalActivityBadge attention={marks.workspaces.get(workspace.id)} /> : null}
            <Pressable ref={hoverTitle(pinned ? '取消置顶' : '置顶')} onPress={() => sessionMemory.pin(id, workspace.id)} accessibilityRole="button" accessibilityLabel={`${pinned ? '取消置顶' : '置顶'}${workspace.title}`} style={styles.pin}><Text style={styles.pinText}>{pinned ? '★' : '☆'}</Text></Pressable>
            <CloseButton label={`关闭工作区 ${workspace.title}`} disabled={!connected || !canManage(workspace) || busy(workspace.id)}
              onPress={() => { setCloseError(null); void requestWorkspaceClose(machine, workspace, confirmClose).catch(error => setCloseError(describeError(error))); }} />
          </View>
          {pendingByWorkspace[workspace.id] ? <Text style={styles.attention}>{pendingByWorkspace[workspace.id]} 项待处理</Text> : null}
          {list.map((surface) => {
            const selected = target?.surfaceId === surface.id;
            const surfaceActivity = activity[activityKey({ workspaceId: workspace.id, surfaceId: surface.id })];
            const mark = marks.terminals.get(terminalKey(workspace.id, surface.id));
            const terminalMenu = desktop ? contextMenuProps((point) => {
              setCloseError(null);
              menu.open(point, terminalMenuItems({ ...common, actions: terminalActions, rename: terminalRename, surface, count: list.length }));
            }) : {};
            return <View key={surface.id} style={[styles.surfaceRow, selected && styles.selected]} {...terminalMenu}>
              <Pressable ref={desktop ? hoverTitle(surface.title) : undefined} onPress={() => openSurface(machine, workspace.id, surface.id)}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.surface, hovered && !selected && styles.hovered]}
                accessibilityRole="button" accessibilityLabel={surface.title} accessibilityState={{ selected }}
                accessibilityValue={attentionText(mark, surfaceActivity?.status === 'running') ? { text: attentionText(mark, surfaceActivity?.status === 'running') } : undefined}>
                <TerminalActivityBadge activity={surfaceActivity} attention={mark} />
                {surfaceKindBadge(surface) && surface.title !== surfaceKindBadge(surface) ? <Text style={{ color: colors.magenta, fontSize: 10, fontWeight: '700' }}>{surfaceKindBadge(surface)}</Text> : null}
                <Text numberOfLines={2} style={styles.surfaceText}>{surface.title}</Text>
              </Pressable>
              <CloseButton label={`关闭终端 ${surface.title}`} disabled={!connected || !canCloseTerminal(workspace, list.length) || busy(workspace.id)}
                onPress={() => { setCloseError(null); void requestTerminalClose(machine, terminalActions, workspace, surface, confirmClose).catch(error => setCloseError(describeError(error))); }} />
            </View>;
          })}
        </View>;
          })}
        </View>
      ))}
      {empty && !(computer && currentFolded) ? <Text style={styles.hint}>{empty}</Text> : null}
        </View>)}
    </ScrollView>
    {menu.element}
    {terminalRename.element}
    {dialog ? <NameDialog
      key={dialog.key}
      visible={dialog.open}
      {...(dialog.kind === 'create'
        ? { title: '新建工作区', message: selectedWindow ? `会建在${windowLabel(selectedWindow)}里。` : undefined, confirmLabel: '新建' }
        : { title: '重命名工作区', initialValue: dialog.workspace.title, confirmLabel: '重命名' })}
      placeholder="工作区名称"
      onCancel={dismissDialog}
      onSubmit={(title) => {
        dismissDialog();
        if (dialog.kind === 'create') void create(title);
        else void workspaceActions.rename(dialog.workspace.id, title);
      }}
    /> : null}
  </View>;
}
/** `onPointerDown` for a view on the web, where React Native's types expect its own event. */
const pointerDown = (handler: (event: PointerLike & { target?: unknown }) => void): object => ({ onPointerDown: handler });

const styles = StyleSheet.create({
  sidebar: {
    flex: 1,
    minHeight: 0,
    width: 276,
    backgroundColor: colors.surfaceSunken,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.divider,
    padding: 12,
    gap: 12,
  },
  controls: { flexShrink: 0, gap: 11 },
  scroller: { flex: 1, minHeight: 0 },
  header: { gap: 8 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: colors.ink, fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
  desktopTitle: { fontSize: 15.5, flex: 1 },
  refresh: { width: 44, height: 30, marginRight: 4, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  refreshText: { fontSize: 12, color: colors.inkDim, fontWeight: '600' },
  add: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  hovered: { backgroundColor: colors.surfaceRaised },
  dimmed: { opacity: 0.4 },
  search: {
    height: 36,
    paddingHorizontal: 13,
    color: colors.ink,
    backgroundColor: colors.surface,
    borderRadius: 18,
    fontSize: 13.5,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  list: { gap: 14, paddingBottom: 20 },
  computer: { gap: 14 },
  sectionBlock: { gap: 12 },
  groupHeading: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10 },
  groupDot: { width: 7, height: 7, borderRadius: 4 },
  groupChevron: { color: colors.muted, fontSize: 11 },
  groupHeadingText: { flex: 1, color: colors.muted, fontSize: 12, fontWeight: '700' },
  groupCount: { color: colors.muted, fontSize: 11 },
  group: { gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  workspace: { flex: 1, color: colors.ink, fontSize: 14, fontWeight: '700', letterSpacing: -0.1 },
  pin: { padding: 7 },
  pinText: { color: colors.yellow, fontSize: 17 },
  surfaceRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingRight: 4 },
  surface: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 12 },
  selected: { backgroundColor: colors.surfaceRaised },
  surfaceText: { flex: 1, color: colors.inkDim, fontSize: 13, fontWeight: '500' },
  hint: { color: colors.muted, fontSize: 13 },
  attention: { color: colors.yellow, fontSize: 11.5, fontWeight: '600', paddingHorizontal: 4 },
  error: { color: colors.red, fontSize: 12 },
});

import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions } from 'react-native';
import { confirmClose } from '../platform/confirm';
import { desktopBridge } from '../platform/desktop';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { TerminalInputHandle } from '../../modules/terminal-input';
import { HostStatusStore } from '../session/hostStatus';
import { SurfaceActions } from '../session/surfaceActions';
import { canCloseTerminal, isTerminalSurface, pickDefaultTarget, surfaceKindBadge } from '../session/surfaces';
import { requestTerminalClose } from '../session/closeRequests';
import { actionErrorText, workspaceActionsFor } from '../session/workspaceActions';
import { describeError } from '../session/terminalSession';
import { TerminalConversationStore } from '../session/terminalConversation';
import { useConnectionStatus, useMachine, useStore } from '../state/hooks';
import { backToWorkspaces, showWorkspaces } from '../state/navigation';
import { clampFontSize, FONT_SIZE_MAX, FONT_SIZE_MIN, setPrefs, usePrefs } from '../state/prefs';
import { useAppearance } from '../state/appearance';
import { sessionMemory } from '../state/sessionMemory';
import { useTerminalPresentation } from '../state/terminalPresentation';
import { usePhoneViewport } from '../session/phoneViewport';
import { useTerminalKeyFallback, useTerminalRefocus } from '../input/terminalFocus';
import { setQuickOpen, showNotice } from './quickOpenState';
import { BatteryBadge } from './BatteryBadge';
import { GlassSurface } from './GlassSurface';
import { Icon, type IconName } from './Icon';
import { InputBar } from './InputBar';
import { ProjectBrowser } from './ProjectBrowser';
import { SharedFilesBar, SharedFilesSheet } from './SharedFiles';
import { SharedFilesStore } from '../session/sharedFiles';
import { FileTreeStore, projectSource, shareSource, type FileSource } from '../session/fileTree';
import { FolderSyncPanel, folderSyncAvailable, useFolderSyncSummary } from './FolderSyncPanel';
import { fileName } from '../session/filePreview';
import { FileTabsStore, type FileTab } from '../session/fileTabs';
import { FilePreview } from './FilePreview';
import { largeTextReader } from './fileCopies';
import { useTerminalPathClicks } from './terminalPaths';
import type { RpcChannel } from '../session/terminalSession';
import { FileTreePanel } from './FileTreePanel';
import { DROP_ZONE, secondClick } from './fileDrag';
import { isGuest, statusBanner, statusColor, statusLabel } from './status';
import { Sheet, SheetRow, useSheet } from './Sheet';
import { terminalColumns, TerminalView, type TerminalViewHandle } from './TerminalView';
import { TerminalChatView } from './TerminalChatView';
import { TerminalCleanView } from './TerminalCleanView';
import { CmuxSurfacePreview, ImageLightboxModal, TerminalImageContext, type LightboxTarget, type TerminalImageContextValue } from './RemoteImage';
import { colors, fonts } from './theme';
import { useConversationImages } from './useConversationImages';
import { useKeyboardVisible } from './useKeyboardVisible';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { hideDesktopWindow, onDesktopCommand, shortcutLabel, useDesktopShell } from './desktopShell';
import { CloseButton } from './CloseButton';
import { contextMenuProps, hoverTitle, useContextMenu } from './ContextMenu';
import { terminalMenuItems } from './desktopMenus';
import { useTerminalRename } from './useTerminalRename';
import type { Machine } from '../state/appStore';
import type { SurfaceInfo } from '../session/surfaces';
import { activityKey } from '../session/terminalActivity';
import { attentionText, TerminalActivityBadge, useTerminalActivity } from './TerminalActivityBadge';
import { attentionEntries, attentionMarks, terminalKey } from '../session/attention';
import { bannerAction, placeholderLabel, staleScreenNotice, terminalPlaceholder, useOfflineFor, type PlaceholderAction } from './terminalPlaceholder';

/**
 * The terminal tab. Top to bottom: back to the list, the workspace and its
 * terminals (hidden while typing), the terminal, the key row, and the input
 * right above the keyboard. The tab bar is hidden here.
 *
 * In the chip row, "+" opens a new terminal in the workspace and × (or a long
 * press) closes one on the computer. The title row shows the Mac's battery.
 *
 * On a phone the title row also holds the 纯净/对话/终端 switch and a "⋯"
 * menu (files, search and copy, wrapping, text size), so the rows that held
 * them go to the terminal. The desktop window, whose sidebar already names
 * the workspace, has one row: the terminal tabs, then the switch and icon
 * buttons for wrapping, search and files. A right click on a tab opens its
 * menu; ⌘W closes the terminal on screen.
 *
 * A phone in landscape keeps only one short title row: the terminal chips
 * move into the "⋯" menu and the input bar drops its shortcut row.
 */
function selectionHaptic() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Haptics = require('expo-haptics') as typeof import('expo-haptics');
    void Haptics.selectionAsync?.().catch(() => undefined);
  } catch {}
}

export function TerminalScreen() {
  const { width, height } = useWindowDimensions();
  const { tabletSidebar } = usePrefs();
  const insets = useSafeAreaInsets();
  // The desktop window draws its sidebar around every page; tablets get one here.
  const desktopShell = useDesktopShell();
  const split = !desktopShell && tabletSidebar && width >= 850 && Math.min(width, height) >= 600;
  return <View style={styles.layout}>
    {split ? <View style={{ paddingTop: insets.top, paddingBottom: insets.bottom, backgroundColor: colors.surfaceSunken }}><WorkspaceSidebar /></View> : null}
    <TerminalPane sidebar={split || desktopShell} />
  </View>;
}

function TerminalPane({ sidebar }: { sidebar: boolean }) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const machine = useMachine();
  const { channel, session } = machine;
  const status = useConnectionStatus(channel);
  const state = useStore(session);
  const { workspaces, surfaces, known, selectedWindowId } = useStore(machine.workspaces);
  const { fontSize, inputMode, desktopInputMode, terminalWrap, desktopTerminalWrap, desktopFilesPanel, desktopFilesWidth } = usePrefs();
  const target = state.target;
  const siblings = target ? (surfaces[target.workspaceId] ?? known.surfaces[target.workspaceId] ?? []) : [];
  const surface = siblings.find((s) => s.id === target?.surfaceId);
  const cmuxChat = Boolean(surface?.cmuxChat);
  // Start native chats in 对话, still respecting a view the user chose for this tab.
  const [terminalPresentation, setTerminalPresentation] = useTerminalPresentation(machine.computer?.id ?? 'demo', target?.surfaceId, cmuxChat ? 'chat' : undefined);
  const desktop = desktopBridge() !== null;
  const compact = !desktop;
  // Phone landscape: about 390 pt of height, so every row of chrome costs terminal lines.
  const landscape = compact && !sidebar && windowWidth > windowHeight && windowHeight < 500;
  const menu = useSheet();
  const tabsSheet = useSheet();
  const capsuleSwipe = useRef<{ x: number; y: number; swiped: boolean } | null>(null);
  const stageGesture = useRef<{ x: number; y: number; edgeBack: boolean; axis: 'h' | 'v' | null; done: boolean } | null>(null);
  const [tabToast, setTabToast] = useState<string | null>(null);
  const tabToastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (tabToastTimer.current) clearTimeout(tabToastTimer.current); }, []);
  const terminalView = useRef<TerminalViewHandle>(null);
  // 对话 and 纯净 both show the conversation record (TerminalChatView, TerminalCleanView) and send whole lines.
  const chat = terminalPresentation !== 'terminal';
  const clean = terminalPresentation === 'clean';
  const conversation = useMemo(() => new TerminalConversationStore(channel, session, machine.terminalRepository), [channel, session, machine.terminalRepository]);
  const inputRef = useRef<TerminalInputHandle>(null);
  const desktopShell = useDesktopShell();
  const tabMenu = useContextMenu();
  const terminalRename = useTerminalRename(machine);
  const keyboardVisible = useKeyboardVisible();
  const [targetError, setTargetError] = useState<string | null>(null);
  const [pickAttempt, setPickAttempt] = useState(0);
  const [projectOpen, setProjectOpen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxTarget | null>(null);
  const [paneSize, setPaneSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [fitTargetKey, setFitTargetKey] = useState<string | null>(null);
  const appearance = useAppearance();
  // 文件夹同步 (Mac app): the button right of 文件 and its panel.
  const [syncOpen, setSyncOpen] = useState(false);
  const syncAvailable = useMemo(() => folderSyncAvailable(), []);
  const syncSummary = useFolderSyncSummary(machine.computer?.id ?? null);
  // A window someone shared: its folder's files open with this device's own apps.
  const shared = Boolean(machine.computer?.share);
  const sharedFiles = useMemo(() => shared ? new SharedFilesStore(channel) : null, [shared, channel]);
  const [filesOpen, setFilesOpen] = useState(false);
  const showFiles = () => shared ? setFilesOpen(true) : setProjectOpen(true);
  // Desktop: the file tree right of the terminal (FileTreePanel), the terminal's folder or the shared one.
  const treeOpen = desktopShell && desktopFilesPanel;
  const fileTreeKey = shared ? 'share' : state.target ? `${state.target.workspaceId}\n${state.target.surfaceId}` : null;
  // The tree and the preview of this terminal's folder (or the shared one) share one source.
  const files = useMemo(() => desktopShell && fileTreeKey ? filesFor(channel, fileTreeKey, () => shared ? shareSource(channel)
    : projectSource(channel, { workspaceId: state.target!.workspaceId, surfaceId: state.target!.surfaceId })) : null,
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names the target.
  [desktopShell, fileTreeKey, channel, shared]);
  const fileTree = treeOpen ? files?.tree ?? null : null;
  // The computer is this Mac (the app beside its own gateway): its files open and drag in place.
  const filesHere = !shared && (channel as { directIsLocal?: boolean }).directIsLocal === true;
  // Desktop: open files are tabs after the terminal tabs (session/fileTabs), one set per workspace.
  const tabsKey = shared ? 'share' : state.target?.workspaceId ?? null;
  const fileTabs = useMemo(() => desktopShell && tabsKey ? fileTabsFor(channel, tabsKey) : null, [desktopShell, tabsKey, channel]);
  const tabsState = useStore(fileTabs ?? NO_FILE_TABS);
  const shownFile = tabsState.tabs.find((tab) => tab.id === tabsState.active) ?? null;
  // ⌘-click a path in the output: a preview tab. A relative one is in the terminal's folder (the shared one for a guest).
  const previewPath = useCallback((printed: string) => {
    if (!files || !fileTabs) return;
    const relative = !printed.startsWith('/') && !printed.startsWith('~/');
    const path = relative ? printed.replace(/^\.\//, '') : printed;
    const root = files.tree.getState().root;
    const local = !filesHere ? null : !relative ? (printed.startsWith('/') ? printed : null) : root ? `${root.replace(/\/$/, '')}/${path}` : null;
    fileTabs.open({ path, name: fileName(path), local }, files.tree.source);
  }, [files, fileTabs, filesHere]);
  const [terminalActive, setTerminalActive] = useState(false);
  useTerminalPathClicks(desktopShell && terminalActive && Boolean(files) && !shownFile, previewPath);
  const isOpen = status.state === 'open';
  const actions = useMemo(() => new SurfaceActions(machine), [machine]);
  const { running, error: actionError } = useStore(actions);
  const workspaceActions = workspaceActionsFor(machine);
  const workspaceActionState = useStore(workspaceActions);
  const host = useMemo(() => new HostStatusStore(channel), [channel]);
  const { battery } = useStore(host);
  const activity = useTerminalActivity(machine);
  const { items: inboxItems } = useStore(machine.inbox);
  const localAttention = attentionEntries({ computerId: machine.computer?.id ?? null, items: inboxItems, activity, terminals: [] });
  const tabMarks = attentionMarks(localAttention);
  useEffect(() => () => conversation.dispose(), [conversation]);
  useEffect(() => {
    if (!sharedFiles || !terminalActive) return;
    sharedFiles.start();
    return () => sharedFiles.stop();
  }, [sharedFiles, terminalActive]);

  // Battery: read on focus, then every minute until the tab loses focus.
  useFocusEffect(
    useCallback(() => {
      setTerminalActive(true);
      host.start();
      const current = machine.session.getState().target;
      if (machine.computer && current) {
        const previous = sessionMemory.computer(machine.computer.id).recent.find((entry) => entry.workspaceId === current.workspaceId && entry.surfaceId === current.surfaceId);
        if (previous) sessionMemory.visit(machine.computer.id, previous);
      }
      return () => { setTerminalActive(false); host.stop(); };
    }, [host, machine]),
  );

  // An action's error belongs to the workspace it was made in.
  const workspaceId = target?.workspaceId;
  useEffect(() => {
    actions.clearError();
  }, [actions, workspaceId]);

  // Opened from the tab bar before choosing a terminal: follow whatever cmux has focused.
  useEffect(() => {
    if (!isOpen || session.getState().target) return;
    const intent = session.selectionVersion;
    let cancelled = false;
    pickDefaultTarget(channel)
      .then((picked) => {
        if (cancelled || session.getState().target || session.selectionVersion !== intent) return;
        if (picked) {
          setTargetError(null);
          session.setTarget(picked);
        } else {
          setTargetError('电脑上没有打开的终端');
        }
      })
      .catch((error: unknown) => {
        if (!cancelled && !session.getState().target && session.selectionVersion === intent) setTargetError(describeError(error));
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, channel, session, pickAttempt]);

  // The list may show another cmux window; the open terminal keeps its own titles.
  const workspace = workspaces.find((w) => w.id === target?.workspaceId) ?? (target ? known.workspaces[target.workspaceId] : undefined);
  const readOnly = workspace?.access === 'read';
  // Desktop: keys pressed after a click elsewhere in the window still reach the terminal.
  // Not while a file tab is shown: the terminal and its input are behind it.
  useTerminalKeyFallback(inputRef, desktop && terminalActive && !readOnly && !shownFile);
  // Desktop: whatever selected a terminal (sidebar, tab, shortcut), typing goes
  // to it next, and coming back to the window resumes typing where it was.
  const focusInput = useCallback(() => {
    if (!desktop || readOnly || fileTabs?.active()) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    // Never take the keys from a field the user is typing in (sidebar filter, dialogs).
    if (active && active !== document.body && (active.tagName === 'INPUT' || (active.tagName === 'TEXTAREA' && !active.closest('#panecast-terminal')))) return;
    if (typeof window !== 'undefined' && window.getSelection()?.isCollapsed === false) return;
    void inputRef.current?.focus();
  }, [desktop, readOnly, fileTabs]);
  // Desktop: after a click on a tab, a header button or the find bar's close,
  // focus is back in the input before the next key (the input method needs it there).
  const refocusSoon = useTerminalRefocus(inputRef, desktop && !readOnly);
  useEffect(() => {
    if (!desktop || !terminalActive) return;
    const timer = setTimeout(focusInput, 0);
    return () => clearTimeout(timer);
  }, [desktop, terminalActive, target?.workspaceId, target?.surfaceId, terminalPresentation, focusInput]);
  useEffect(() => {
    if (!desktop || typeof window === 'undefined') return;
    const regained = () => { if (terminalActive) setTimeout(focusInput, 0); };
    window.addEventListener('focus', regained);
    return () => window.removeEventListener('focus', regained);
  }, [desktop, terminalActive, focusInput]);
  useEffect(() => onDesktopCommand((command) => {
    // ⌘W closes the file tab on screen, else the terminal.
    const file = fileTabs?.active();
    if (command.kind === 'close' && file) { fileTabs!.close(file.id); return; }
    if (command.kind === 'find' && !chat && !file) terminalView.current?.openTools();
    if (command.kind === 'focus') setTimeout(() => { if (!readOnly) void inputRef.current?.focus(); }, 0);
    if (command.kind === 'close') closeShownTerminal(machine, actions, setTargetError);
    if (command.kind === 'projectFiles') { if (shared) setFilesOpen(true); else setProjectOpen(true); }
    if (command.kind === 'presentation') setTerminalPresentation(command.mode);
    if (command.kind === 'new' && !desktopShell && target && !readOnly) void actions.create(target.workspaceId);
  }), [chat, readOnly, machine, actions, fileTabs, shared, setTerminalPresentation, desktopShell, target]);

  const nonTerminal = Boolean(surface && !isTerminalSurface(surface));
  useEffect(() => {
    if (!compact || !terminalActive || nonTerminal || !target) return;
    const timer = setInterval(() => { void session.checkLiveScreen(); }, 6000);
    return () => clearInterval(timer);
  }, [compact, terminalActive, nonTerminal, target, session]);
  const fallbackSurfaceId = nonTerminal ? siblings.find(isTerminalSurface)?.id ?? target?.surfaceId ?? null : target?.surfaceId ?? null;
  useEffect(() => {
    if (nonTerminal) session.cancelNonTerminalSubscription();
  }, [nonTerminal, session]);
  useEffect(() => {
    if (terminalActive && chat && !nonTerminal) conversation.start(); else conversation.stop();
    return () => conversation.stop();
  }, [conversation, terminalActive, chat, nonTerminal]);
  const defaultSnapshotLabel = surface?.title ?? workspace?.title ?? '电脑画面';
  // The terminal view on a phone: the agent's images, which its TUI cannot show.
  const agentImages = useConversationImages(machine, target ?? null, terminalActive && compact && !chat && !nonTerminal);
  const imageContext: TerminalImageContextValue = {
    channel,
    target: target ?? null,
    fallbackSurfaceId,
    windowId: selectedWindowId,
    shared,
    connected: isOpen,
    openPath: (path, label) => setLightbox({ kind: 'path', path, label: label ?? fileName(path) }),
    openUri: (uri, label) => setLightbox({ kind: 'uri', uri, label: label ?? '图片' }),
    openSnapshot: (label) => setLightbox({ kind: 'snapshot', label: label ?? defaultSnapshotLabel }),
  };
  const placeholder = terminalPlaceholder({ status, hasTarget: Boolean(target), subscription: state.subscription, subscriptionError: state.subscriptionError, targetError, guest: isGuest(machine) });
  // With nothing on screen the message and its button sit in the middle of
  // the terminal; the banner would only repeat them.
  const emptyTerminal = !nonTerminal && !chat && state.screen.rows.length === 0 && !state.browse;
  const guest = isGuest(machine);
  // Disconnected with a screen showing: say how old it is, so it is not taken
  // for live output (after a moment, so a brief reconnect does not flash it).
  const offlineSettled = useOfflineFor(status.state === 'open');
  // Quiet Status Gate on phones: brief 1-2s reconnects stay silent instead of flashing a yellow banner.
  const statusProblem = compact && !offlineSettled && status.state !== 'auth_failed' ? null : statusBanner(status, guest);
  const stale = machine.mode === 'demo' || nonTerminal ? null : staleScreenNotice({ status, hasScreen: !chat && state.screen.rows.length > 0, screenAt: state.screenAt, settled: offlineSettled });
  const banner = stale?.text ?? statusProblem ?? (emptyTerminal || nonTerminal ? null : state.subscriptionError ?? targetError);
  const fix = stale ? stale.action : banner ? bannerAction({ status, subscription: state.subscription, subscriptionError: state.subscriptionError, targetError }) : null;
  // One button for one fix: an empty terminal already shows it in the middle.
  const bannerFix = fix && !(emptyTerminal && placeholder.action === fix) ? fix : null;
  const runPlaceholderAction = (action: PlaceholderAction) => {
    // Starts the connection over now, from whatever state it is in.
    if (action === 'reconnect') {
      const connection = channel as { reconnect?: () => void; wake?: () => void };
      if (connection.reconnect) connection.reconnect();
      else connection.wake?.();
    }
    else if (action === 'retryTerminal') session.retrySubscription();
    else { setTargetError(null); setPickAttempt((attempt) => attempt + 1); }
  };
  // The last reading stays in the store while disconnected; it is stale, so hide it.
  const showBattery = isOpen && battery !== null;
  const side = { paddingLeft: insets.left, paddingRight: insets.right };
  const presentationTabs = (['clean', 'chat', 'terminal'] as const).map(mode => <Pressable key={mode} onPress={() => { setTerminalPresentation(mode); refocusSoon(); }}
    // The segment is 30 pt tall; the slop makes each half a 44 pt target.
    hitSlop={compact ? SEGMENT_SLOP : undefined}
    style={[compact || desktopShell ? styles.segmentTab : styles.presentationTab, mode === terminalPresentation && (compact ? styles.compactPresentationSelected : styles.presentationSelected)]} accessibilityRole="tab" accessibilityState={{ selected: mode === terminalPresentation }}
    accessibilityLabel={PRESENTATIONS[mode].label}>
    <Text style={[styles.presentationText, mode === terminalPresentation && (compact ? styles.compactPresentationTextSelected : styles.presentationTextSelected)]}>{PRESENTATIONS[mode].title}</Text>
  </Pressable>);
  const changeFontSize = (delta: number) => setPrefs({ fontSize: clampFontSize(fontSize + delta) });
  const activeSiblingIndex = surface ? siblings.findIndex((s) => s.id === surface.id) : -1;
  const closeSurfaceItem = (item: SurfaceInfo) => {
    if (!target || !isOpen || !workspace || readOnly) return;
    const busy = running !== null || Boolean(workspaceActionState.pending[target.workspaceId]);
    if (busy) return;
    void requestTerminalClose(machine, actions, workspace, item, confirmClose).then(() => {
      if (!desktop && !sidebar && session.getState().target === null) showWorkspaces();
    }, (error) => setTargetError(describeError(error)));
  };
  const stepSiblingTab = (delta: -1 | 1) => {
    if (!target || siblings.length < 2 || activeSiblingIndex < 0) return;
    const nextIndex = activeSiblingIndex + delta;
    if (nextIndex < 0 || nextIndex >= siblings.length) return;
    const nextSurface = siblings[nextIndex];
    actions.clearError();
    session.setTarget({ workspaceId: target.workspaceId, surfaceId: nextSurface.id });
    selectionHaptic();
    if (tabToastTimer.current) clearTimeout(tabToastTimer.current);
    setTabToast(`${nextSurface.title} · ${nextIndex + 1}/${siblings.length}`);
    tabToastTimer.current = setTimeout(() => setTabToast(null), 1100);
  };
  // A terminal's tab in the desktop header row.
  const terminalChip = (item: SurfaceInfo) => {
    if (!target) return null;
    const selected = item.id === target.surfaceId && !shownFile;
    const itemActivity = activity[activityKey({ workspaceId: target.workspaceId, surfaceId: item.id })];
    const itemMark = tabMarks.terminals.get(terminalKey(target.workspaceId, item.id));
    const closable = canCloseTerminal(workspace, siblings.length);
    const busy = running !== null || Boolean(workspaceActionState.pending[target.workspaceId]);
    const close = () => closeSurfaceItem(item);
    const menuProps = desktop && workspace ? contextMenuProps((point) => tabMenu.open(point, terminalMenuItems({
      deps: machine, actions, rename: terminalRename, workspace, surface: item, count: siblings.length, connected: isOpen, busy, onError: setTargetError,
    }))) : {};
    return (
      <View key={item.id} style={[styles.terminalChip, selected && styles.chipSelected, busy && !selected && styles.chipBusy]} {...menuProps}>
      <Pressable
        ref={desktop ? hoverTitle(item.title) : undefined}
        onPress={() => {
          actions.clearError();
          fileTabs?.activate(null);
          session.setTarget({ workspaceId: target.workspaceId, surfaceId: item.id });
          // Also for the tab already selected, where no terminal change refocuses.
          refocusSoon();
        }}
        onLongPress={close}
        disabled={busy}
        hitSlop={CHIP_SLOP}
        style={styles.terminalChipLabel}
        accessibilityRole="tab"
        accessibilityLabel={item.title}
        accessibilityState={{ selected, disabled: busy }}
        accessibilityValue={attentionText(itemMark, itemActivity?.status === 'running') ? { text: attentionText(itemMark, itemActivity?.status === 'running') } : undefined}
        accessibilityHint={closable ? '长按可以关闭这个终端' : undefined}
      >
        <TerminalActivityBadge activity={itemActivity} attention={selected ? undefined : itemMark} color={selected ? colors.green : colors.muted} />
        {surfaceKindBadge(item) && item.title !== surfaceKindBadge(item) ? <Text style={[styles.fileTabKind, { color: colors.magenta }]} numberOfLines={1}>{surfaceKindBadge(item)}</Text> : null}
        <Text style={[styles.chipText, selected && styles.chipTextSelected]} numberOfLines={1}>
          {item.title}
        </Text>
      </Pressable>
      {closable ? <CloseButton label={`关闭终端 ${item.title}`} disabled={busy || !isOpen} onPress={close} /> : null}
      </View>
    );
  };
  const newTerminalChip = target ? (
    <Pressable
      ref={desktop ? hoverTitle(`新建终端（${shortcutLabel('T')}）`) : undefined}
      onPress={() => void actions.create(target.workspaceId)}
      disabled={running !== null || readOnly}
      hitSlop={CHIP_SLOP}
      style={({ pressed }) => [styles.chip, styles.newChip, desktopShell && styles.desktopNewChip, pressed && styles.newChipPressed, running === 'close' && styles.chipBusy]}
      accessibilityRole="button"
      accessibilityLabel="新建终端"
      accessibilityState={{ disabled: running !== null || readOnly, busy: running === 'create' }}
    >
      <View style={styles.newChipIcon}>
        {running === 'create' ? (
          <ActivityIndicator size="small" color={colors.green} style={styles.newChipSpinner} />
        ) : (
          <Icon name="plus" size={12} color={colors.green} />
        )}
      </View>
      {desktopShell ? null : <Text style={styles.newChipText}>新建</Text>}
    </Pressable>
  ) : null;
  // An open file's tab: italic while it is the preview tab, kept open by a double click.
  const fileTabChip = (store: FileTabsStore, tab: FileTab, selected: boolean) => {
    const name = tab.file.name;
    const menuProps = contextMenuProps((point) => tabMenu.open(point, [
      ...(!tab.pinned ? [{ label: '保持打开', onPress: () => store.pin(tab.id) }] : []),
      { label: '关闭', onPress: () => store.close(tab.id) },
      { label: '关闭其他', onPress: () => store.closeOthers(tab.id), disabled: tabsState.tabs.length < 2 },
      { label: '全部关闭', onPress: () => store.closeAll() },
    ]));
    return <View key={tab.id} style={[styles.terminalChip, selected && styles.chipSelected]} {...menuProps}>
      <Pressable ref={hoverTitle(tab.file.local ?? tab.file.path)} onPress={() => { store.activate(tab.id); if (secondClick(tab.id)) store.pin(tab.id); }}
        hitSlop={CHIP_SLOP} style={styles.terminalChipLabel} accessibilityRole="tab" accessibilityLabel={tab.pinned ? name : `${name}（预览）`} accessibilityState={{ selected }}>
        <Text style={[styles.fileTabKind, { color: fileKindColor(name) }]} numberOfLines={1}>{fileKindLabel(name)}</Text>
        <Text style={[styles.chipText, selected && styles.chipTextSelected, !tab.pinned && styles.previewTab]} numberOfLines={1}>{name}</Text>
      </Pressable>
      <CloseButton label={`关闭 ${name}`} onPress={() => { store.close(tab.id); if (!store.active()) refocusSoon(); }} />
    </View>;
  };
  const wrapOn = desktop ? desktopTerminalWrap : terminalWrap;
  // The desktop window's single header row: tabs left, mode and tools right.
  const desktopHeader = desktopShell ? (
    <View style={[styles.header, styles.desktopHeader]}>
      <View style={styles.desktopRow}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.desktopTabs} contentContainerStyle={styles.desktopTabsContent}>
          {target && siblings.length > 0 ? siblings.map(terminalChip) : <Text style={styles.desktopEmpty} numberOfLines={1}>{workspace?.title ?? '终端'}</Text>}
          {newTerminalChip}
          {fileTabs && tabsState.tabs.length ? <View style={styles.tabDivider} /> : null}
          {fileTabs ? tabsState.tabs.map((tab) => fileTabChip(fileTabs, tab, tab.id === tabsState.active)) : null}
        </ScrollView>
        <View style={styles.desktopTools}>
          {status.state !== 'open' ? <View ref={hoverTitle(statusLabel(status, guest))} style={styles.subtitleRow}>
            <View style={[styles.dot, { backgroundColor: statusColor(status) }]} />
            <Text style={styles.subtitle} numberOfLines={1}>{statusLabel(status, guest)}</Text>
          </View> : null}
          {showBattery || machine.mode === 'demo' ? <View style={styles.badges}>
            {showBattery ? <BatteryBadge battery={battery} onPress={() => void host.refresh()} /> : null}
            {machine.mode === 'demo' ? <Text style={styles.demoBadge}>演示</Text> : null}
          </View> : null}
          <View style={styles.segment} accessibilityRole="tablist">{presentationTabs}</View>
          {!chat ? <HeaderButton icon="wrap" active={wrapOn} onPress={() => { setPrefs({ desktopTerminalWrap: !wrapOn }); refocusSoon(); }}
            label={wrapOn ? '切换为原始列宽' : '切换为自动折行'} title={wrapOn ? '自动折行：开' : '自动折行：关（保留电脑上的原始列宽）'} /> : null}
          {!chat ? <HeaderButton icon="search" onPress={() => terminalView.current?.openTools()} label="在终端输出中搜索" title={`查找（${shortcutLabel('F')}）`} /> : null}
          {!chat ? <HeaderButton icon="copy" onPress={() => { terminalView.current?.openOutput(); refocusSoon(); }} label="复制终端输出" title="复制输出" /> : null}
          {target ? <HeaderButton icon="folder" active={treeOpen} onPress={() => { setPrefs({ desktopFilesPanel: !treeOpen }); refocusSoon(); }}
            label={treeOpen ? '关闭文件栏' : shared ? '显示分享目录里的文件' : '显示终端所在目录的文件'} title={treeOpen ? '关闭文件栏' : shared ? '分享目录里的文件' : '文件'} /> : null}
          {machine.computer && syncAvailable ? <View testID="folder-sync-button">
            <HeaderButton icon="sync" active={syncOpen} onPress={() => setSyncOpen(true)} label="文件夹同步" title={syncSummary.text ?? '文件夹同步：和这台 Mac 上的文件夹保持一样'} />
            {syncSummary.color ? <View pointerEvents="none" style={[styles.syncDot, { backgroundColor: syncSummary.color }]} /> : null}
          </View> : null}
        </View>
      </View>
      {target && actionError ? <Text style={styles.actionError} numberOfLines={2}>{actionError}</Text> : null}
      {target && workspaceActionState.error?.workspaceId === target.workspaceId ? <Text style={styles.actionError}>{actionErrorText(workspaceActionState.error)}</Text> : null}
    </View>
  ) : null;

  // The phone's terminal spans the window, less the safe area.
  const columns = sidebar ? null : terminalColumns(windowWidth - insets.left - insets.right, fontSize);
  const currentTargetKey = target ? `${machine.computer?.id ?? 'demo'}:${target.workspaceId}:${target.surfaceId}` : null;
  const fitToPhone = Boolean(compact && currentTargetKey && fitTargetKey === currentTargetKey);
  const fittedGrid = usePhoneViewport({
    enabled: fitToPhone && !chat && !nonTerminal,
    onDisable: () => setFitTargetKey(null),
    onUnsupported: (msg) => showNotice(msg),
    channel,
    target: target ?? null,
    active: terminalActive,
    connected: isOpen,
    readOnly,
    width: paneSize.width || Math.max(0, windowWidth - insets.left - insets.right),
    height: paneSize.height,
    fontSize,
    lineHeightMultiplier: appearance.lineHeight,
  });
  const otherWaitingAttention = localAttention.filter(
    (r) => r.kind !== 'running' && !(r.workspaceId === target?.workspaceId && r.surfaceId === target?.surfaceId),
  ).length;

  const activeSurfaceActivity = target && surface ? activity[activityKey({ workspaceId: target.workspaceId, surfaceId: surface.id })] : undefined;
  const activeKindBadge = surfaceKindBadge(surface);
  const floatingNotice = compact
    ? (target && actionError)
      ?? (target && workspaceActionState.error?.workspaceId === target.workspaceId ? actionErrorText(workspaceActionState.error) : null)
      ?? banner
      ?? tabToast
    : null;
  const isAgentChatMode = chat || cmuxChat;

  // Below the header: the banner (desktop), the terminal/chat stage and the input dock.
  const mainColumn = <>
      {!compact && banner ? <View style={[styles.bannerRow, side]}>
        <Text style={[styles.banner, landscape && styles.landscapeBanner]} numberOfLines={landscape ? 2 : undefined}>{banner}</Text>
        {bannerFix ? <Pressable onPress={() => runPlaceholderAction(bannerFix)} hitSlop={8} style={({ pressed }) => [styles.bannerButton, pressed && styles.pressed]}
          accessibilityRole="button" accessibilityLabel={placeholderLabel(bannerFix)}>
          <Text style={styles.bannerButtonText}>{placeholderLabel(bannerFix)}</Text>
        </Pressable> : null}
      </View> : null}
      <View
        style={[styles.terminal, side]}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setPaneSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
        }}
        onTouchStart={(event) => {
          if (!compact || sidebar) return;
          const touch = event.nativeEvent.touches?.[0];
          if (!touch) return;
          stageGesture.current = {
            x: touch.pageX,
            y: touch.pageY,
            edgeBack: touch.pageX <= insets.left + 26,
            axis: null,
            done: false,
          };
        }}
        onTouchMove={(event) => {
          const g = stageGesture.current;
          const touch = event.nativeEvent.touches?.[0];
          if (!compact || sidebar || !g || g.done || !touch) return;
          const dx = touch.pageX - g.x;
          const dy = touch.pageY - g.y;
          if (!g.axis) {
            if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) { g.axis = 'v'; return; }
            if (Math.abs(dx) > 18 && Math.abs(dx) > 1.8 * Math.abs(dy)) g.axis = 'h';
          }
          if (g.axis !== 'h') return;
          if (g.edgeBack && dx > 68) {
            g.done = true;
            selectionHaptic();
            backToWorkspaces();
            return;
          }
          if (!g.edgeBack && chat && siblings.length > 1 && Math.abs(dx) > 78) {
            g.done = true;
            stepSiblingTab(dx < 0 ? 1 : -1);
          }
        }}
        onTouchEnd={() => { stageGesture.current = null; }}
        onTouchCancel={() => { stageGesture.current = null; }}
      >
        {compact && floatingNotice ? (
          <View style={styles.floatingToastWrap} pointerEvents="box-none">
            <GlassSurface style={styles.floatingToast} fallbackStyle={styles.floatingToastFallback}>
              <Text style={styles.floatingToastText} numberOfLines={2}>{floatingNotice}</Text>
              {banner && bannerFix && floatingNotice === banner ? (
                <Pressable
                  onPress={() => runPlaceholderAction(bannerFix)}
                  hitSlop={8}
                  style={({ pressed }) => [styles.floatingToastAction, pressed && styles.pressed]}
                  accessibilityRole="button"
                  accessibilityLabel={placeholderLabel(bannerFix)}
                >
                  <Text style={styles.floatingToastActionText}>{placeholderLabel(bannerFix)}</Text>
                </Pressable>
              ) : null}
            </GlassSurface>
          </View>
        ) : null}
        {nonTerminal && surface && target ? (
          <CmuxSurfacePreview
            key={`${machine.computer?.id ?? 'demo'}:${target.workspaceId}:${surface.id}`}
            surface={surface}
            channel={channel}
            target={target}
            fallbackSurfaceId={fallbackSurfaceId}
            windowId={selectedWindowId}
            shared={shared}
            connected={isOpen}
            onOpenLightbox={setLightbox}
          />
        ) : clean ? <TerminalCleanView store={conversation} session={session} connected={isOpen} readOnly={readOnly} active={terminalActive} onShowTerminal={() => setTerminalPresentation('terminal')} />
        : chat ? <TerminalChatView desktop={desktop} nativeChat={surface?.cmuxChat} chatTitle={surface?.title} workspaceTitle={workspace?.title} store={conversation} session={session} connected={isOpen} readOnly={readOnly} active={terminalActive} onShowTerminal={() => setTerminalPresentation('terminal')} /> : <TerminalView
          ref={terminalView}
          compact={compact}
          toolsInHeader={desktopShell}
          onFindClosed={refocusSoon}
          agentImages={agentImages}
          active={terminalActive}
          readOnly={readOnly}
          key={`${machine.computer?.id ?? 'demo'}:${target?.workspaceId}:${target?.surfaceId}`}
          session={session}
          state={state}
          fontSize={fontSize}
          onFontSizeChange={(size) => setPrefs({ fontSize: size })}
          placeholder={placeholder.text}
          placeholderAction={placeholder.action ? { label: placeholder.label ?? '重试', onPress: () => runPlaceholderAction(placeholder.action!) } : null}
          onTap={() => {
            if (!desktop) void inputRef.current?.blur();
            else if (!readOnly && window.getSelection()?.isCollapsed !== false) void inputRef.current?.focus();
          }}
        />}
      </View>
      {nonTerminal ? null : <View style={[isAgentChatMode ? (desktop ? styles.desktopChatDock : styles.bottomChat) : styles.bottom, side, { paddingBottom: keyboardVisible ? 0 : Math.max(insets.bottom - 10, 0) }]}>
        {readOnly ? <Text style={[styles.readOnly, landscape && styles.landscapeReadOnly]}>这个来源只允许读取</Text> : null}
        {isOpen && !readOnly && surface?.legacyAgentInput ? (
          <Text style={styles.agentInputHint}>旧网关可能把你的消息标为来自其他代理。请更新电脑端 Panecast。</Text>
        ) : null}
        {sharedFiles && target ? <SharedFilesBar store={sharedFiles} onShowAll={() => desktopShell ? setPrefs({ desktopFilesPanel: true }) : setFilesOpen(true)} /> : null}
        <InputBar key={`${machine.computer?.id ?? 'demo'}:${target?.workspaceId}:${target?.surfaceId}:${terminalPresentation}:${desktop ? desktopInputMode : inputMode}`} session={session} disabled={!target || readOnly} error={state.input.error} inputRef={inputRef}
          presentation={isAgentChatMode ? 'chat' : 'terminal'}
          nativeChat={cmuxChat}
          agentLabel={surface?.cmuxChat === 'chief' ? 'Chief' : surface?.title}
          onSubmitLine={chat ? text => conversation.send(text, { cmuxChat }) : cmuxChat ? text => session.submitLine(text, { cmuxChat }) : undefined}
          compactHeight={landscape} />
      </View>}
  </>;

  return (
    // Android too: edge-to-edge (forced from API 35) stops adjustResize from shrinking the window.
    <KeyboardAvoidingView nativeID="panecast-terminal" style={[styles.screen, compact && styles.phoneScreen]} behavior="padding">
      {desktopShell ? desktopHeader : compact ? (
        <View style={[styles.phoneTopBar, side, { paddingTop: insets.top + 4 }]}>
          <Pressable
            onPress={backToWorkspaces}
            style={({ pressed }) => [styles.circleNavBtn, pressed && styles.pressed]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="返回"
          >
            <Icon name="back" size={16} color={colors.ink} />
          </Pressable>
          <Pressable
            testID="workspace-tab-capsule"
            onPress={() => {
              if (capsuleSwipe.current?.swiped) {
                capsuleSwipe.current = null;
                return;
              }
              tabsSheet.open();
            }}
            onTouchStart={(e) => {
              const t = e.nativeEvent.touches?.[0];
              if (t) capsuleSwipe.current = { x: t.pageX, y: t.pageY, swiped: false };
            }}
            onTouchEnd={(e) => {
              const start = capsuleSwipe.current;
              const t = e.nativeEvent.changedTouches?.[0];
              if (!start || !t) return;
              const dx = t.pageX - start.x;
              const dy = t.pageY - start.y;
              if (Math.abs(dx) >= 26 && Math.abs(dx) > Math.abs(dy) * 1.3 && siblings.length > 1) {
                start.swiped = true;
                stepSiblingTab(dx < 0 ? 1 : -1);
              }
            }}
            style={({ pressed }) => [styles.tabCapsuleFlex, pressed && { opacity: 0.78 }]}
            accessibilityRole="button"
            accessibilityLabel="切换工作区标签"
            accessibilityHint={siblings.length > 1 ? '点按展开全部标签，左右滑动切换相邻标签' : '点按管理标签或新建终端'}
          >
            <GlassSurface style={styles.tabCapsule} fallbackStyle={styles.tabCapsuleFallback}>
              {activeSurfaceActivity?.status === 'running' ? (
                <TerminalActivityBadge activity={activeSurfaceActivity} color={colors.ink} />
              ) : (
                <View style={[styles.dot, { backgroundColor: machine.mode === 'demo' ? colors.yellow : status.state === 'open' ? colors.muted : statusColor(status) }]} />
              )}
              {activeKindBadge ? (
                <Text style={styles.capsuleKindMark} numberOfLines={1}>{activeKindBadge}</Text>
              ) : null}
              <Text style={styles.capsuleTitle} numberOfLines={1}>
                {surface?.title ?? workspace?.title ?? '终端'}
              </Text>
              {siblings.length > 1 && activeSiblingIndex >= 0 ? (
                <Text style={styles.capsuleCount}>{`${activeSiblingIndex + 1}/${siblings.length}`}</Text>
              ) : null}
              <Icon name="expand" size={11} color={colors.muted} />
            </GlassSurface>
          </Pressable>
          {!nonTerminal ? (
            <GlassSurface style={styles.compactSegmentGlass} fallbackStyle={styles.compactSegmentFallback}>
              <View style={styles.compactSegmentRow} accessibilityRole="tablist">
                {presentationTabs}
              </View>
            </GlassSurface>
          ) : null}
          <Pressable
            onPress={menu.open}
            style={({ pressed }) => [styles.circleNavBtn, pressed && styles.pressed]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="更多：文件、搜索复制、折行、字号"
          >
            <Icon name="more" size={16} color={colors.ink} />
            {otherWaitingAttention > 0 ? <View style={styles.quickAttentionDot} /> : null}
          </Pressable>
        </View>
      ) : <View style={[styles.header, side, { paddingTop: insets.top }]}>
        <View style={styles.titleRow}>
          <Pressable
            onPress={backToWorkspaces}
            style={({ pressed }) => [styles.back, pressed && styles.pressed]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="返回"
          >
            <Icon name="back" size={17} color={colors.ink} />
          </Pressable>
          <View style={styles.titleText}>
            <Text style={styles.title} numberOfLines={1}>
              {workspace?.title ?? '终端'}
            </Text>
            <View style={styles.subtitleRow}>
              <View style={[styles.dot, { backgroundColor: machine.mode === 'demo' ? colors.yellow : statusColor(status) }]} />
              <Text style={styles.subtitle} numberOfLines={1}>
                {status.state === 'open' ? (surface?.title ?? '') : statusLabel(status, guest)}
              </Text>
            </View>
          </View>
          {target ? <Pressable onPress={showFiles} style={styles.back} accessibilityRole="button" accessibilityLabel={shared ? '查看分享目录里的文件' : '查看项目文件与 Git 改动'}><Text style={{ color: colors.blue, fontSize: 13 }}>文件</Text></Pressable> : null}
          {showBattery || machine.mode === 'demo' ? (
            <View style={styles.badges}>
              {showBattery ? <BatteryBadge battery={battery} onPress={() => void host.refresh()} /> : null}
              {machine.mode === 'demo' ? <Text style={styles.demoBadge}>演示</Text> : null}
            </View>
          ) : null}
        </View>
        {target && siblings.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {siblings.map(terminalChip)}
              {newTerminalChip}
            </ScrollView>
        ) : null}
        {target && actionError ? (
          <Text style={styles.actionError} numberOfLines={2}>
            {actionError}
          </Text>
        ) : null}
        {target && workspaceActionState.error?.workspaceId === target.workspaceId ? <Text style={styles.actionError}>{actionErrorText(workspaceActionState.error)}</Text> : null}
      </View>}
      {!compact && !desktopShell && !nonTerminal ? <View style={[styles.presentation, side]} accessibilityRole="tablist">
        {presentationTabs}
        {chat && !cmuxChat ? <Text style={styles.chatHint} numberOfLines={1}>直接发送到当前终端</Text> : null}
      </View> : null}
      <TerminalImageContext.Provider value={imageContext}>
      {desktopShell ? <View style={styles.desktopBody}>
        <View style={styles.desktopMain}>
          {/* Drops go to the terminal only: a file tab on screen covers it. */}
          <View nativeID={DROP_ZONE} style={styles.fill}>{mainColumn}</View>
          {shownFile ? <FilePreview key={shownFile.id} store={shownFile.store} guest={shared} /> : null}
        </View>
        {fileTree && target ? <FileTreePanel key={fileTreeKey} store={fileTree} title={shared ? machine.computer?.share?.name ?? '分享目录' : ''} guest={shared} local={filesHere}
          connected={isOpen} width={desktopFilesWidth} onResize={(width) => setPrefs({ desktopFilesWidth: width })}
          onClose={() => { setPrefs({ desktopFilesPanel: false }); refocusSoon(); }} onShowChanges={shared ? undefined : () => setProjectOpen(true)}
          onPreview={(file) => { if (fileTabs && files) fileTabs.open(file, files.tree.source); }}
          onKeep={(file) => { if (fileTabs && files) fileTabs.open(file, files.tree.source, { pin: true }); }} /> : null}
      </View> : mainColumn}
      </TerminalImageContext.Provider>
      <ImageLightboxModal
        request={lightbox}
        channel={channel}
        target={target ?? null}
        fallbackSurfaceId={fallbackSurfaceId}
        windowId={selectedWindowId}
        shared={shared}
        onClose={() => setLightbox(null)}
      />
      {sharedFiles ? <SharedFilesSheet store={sharedFiles} visible={filesOpen} onClose={() => setFilesOpen(false)} /> : null}
      {syncOpen && machine.computer ? <FolderSyncPanel computer={machine.computer} channel={channel} target={target ?? null} onClose={() => { setSyncOpen(false); refocusSoon(); }} /> : null}
      {projectOpen && target ? <ProjectBrowser key={`${machine.computer?.id}:${fallbackSurfaceId ?? target.surfaceId}`} target={{ workspaceId: target.workspaceId, surfaceId: fallbackSurfaceId ?? target.surfaceId }} channel={channel} onClose={() => setProjectOpen(false)} /> : null}
      {tabMenu.element}
      {terminalRename.element}
      {compact ? (
        <Sheet visible={tabsSheet.visible} title={workspace?.title ?? '工作区标签'} onClose={() => tabsSheet.close()} onClosed={tabsSheet.onClosed}>
          <View style={styles.tabGridWrap}>
            {target && siblings.map((item) => {
              const selected = item.id === target.surfaceId;
              const itemActivity = activity[activityKey({ workspaceId: target.workspaceId, surfaceId: item.id })];
              const itemMark = tabMarks.terminals.get(terminalKey(target.workspaceId, item.id));
              const closable = canCloseTerminal(workspace, siblings.length);
              const busy = running !== null || Boolean(workspaceActionState.pending[target.workspaceId]);
              const kind = surfaceKindBadge(item) ?? '终端';
              return (
                <View key={item.id} style={[styles.tabSwitcherCard, selected && styles.tabSwitcherCardSelected]}>
                  <Pressable
                    onPress={() => tabsSheet.close(() => {
                      actions.clearError();
                      session.setTarget({ workspaceId: target.workspaceId, surfaceId: item.id });
                    })}
                    disabled={busy}
                    style={({ pressed }) => [styles.tabSwitcherMain, pressed && styles.pressed]}
                    accessibilityRole="tab"
                    accessibilityLabel={`切换到标签 ${item.title}`}
                    accessibilityState={{ selected, disabled: busy }}
                  >
                    <TerminalActivityBadge activity={itemActivity} attention={selected ? undefined : itemMark} color={selected ? colors.terminalText : colors.muted} />
                    <Text style={[styles.tabSwitcherKind, item.cmuxChat && styles.tabSwitcherKindAgent]}>{kind}</Text>
                    <Text style={[styles.tabSwitcherTitle, selected && styles.tabSwitcherTitleSelected]} numberOfLines={1}>{item.title}</Text>
                    {selected ? <Icon name="check" size={13} color={colors.terminalText} /> : null}
                  </Pressable>
                  {closable ? (
                    <CloseButton
                      label={`关闭终端 ${item.title}`}
                      disabled={busy || !isOpen}
                      onPress={() => closeSurfaceItem(item)}
                    />
                  ) : null}
                </View>
              );
            })}
            {target && !readOnly ? (
              <Pressable
                onPress={() => tabsSheet.close(() => void actions.create(target.workspaceId))}
                disabled={running !== null}
                style={({ pressed }) => [styles.tabSwitcherNewBtn, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="新建终端"
              >
                <Icon name="plus" size={14} color={colors.terminalText} />
                <Text style={styles.tabSwitcherNewText}>在此工作区新建终端</Text>
              </Pressable>
            ) : null}
          </View>
          <SheetRow
            icon="search"
            title="跨工作区快速跳转"
            detail={otherWaitingAttention > 0 ? `${otherWaitingAttention} 个其他终端待你处理` : '搜索所有电脑上的终端与对话'}
            divided
            onPress={() => tabsSheet.close(() => setQuickOpen(true))}
          />
        </Sheet>
      ) : null}
      {compact ? <Sheet visible={menu.visible} title={workspace?.title ?? '终端选项'} onClose={() => menu.close()} onClosed={menu.onClosed}>
        {target && siblings.length > 0 ? (
          <SheetRow
            icon="tabs"
            title={`工作区标签（${siblings.length}）`}
            detail={surface ? `当前：${surface.title}` : '切换、新建或关闭当前工作区的标签'}
            onPress={() => menu.close(() => tabsSheet.open())}
          />
        ) : null}
        <SheetRow icon="search" title="快速切换终端与命令" divided detail={otherWaitingAttention > 0 ? `${otherWaitingAttention} 个其他终端待处理，跨电脑搜索跳转` : '跨电脑搜索终端、待处理跳转或快捷操作'} onPress={() => menu.close(() => setQuickOpen(true))} />
        {showBattery && battery ? (
          <SheetRow
            icon="computer"
            title={`电脑电量 ${Math.round(battery.percent)}%${battery.charging ? ' · 充电中' : ''}`}
            divided
            onPress={() => void host.refresh()}
          />
        ) : null}
        {target ? <SheetRow title={shared ? '分享目录里的文件' : '项目文件与 Git 改动'} detail={shared ? '只含分享目录，点文件取回到手机' : '终端所在目录，点图片或文本直接预览；结构化 Git Diff'} divided onPress={() => menu.close(showFiles)} /> : null}
        {target && !shared ? <SheetRow title="查看电脑画面（终端图片）" detail="截取当前 cmux 窗口，查看 imgcat / Kitty 内联图片" divided onPress={() => menu.close(() => setLightbox({ kind: 'snapshot', label: surface?.title ?? workspace?.title ?? '电脑画面' }))} /> : null}
        {!chat && !nonTerminal ? <>
          <SheetRow icon="search" title="搜索 · 复制输出" divided accessibilityLabel="搜索和复制终端输出" onPress={() => menu.close(() => terminalView.current?.openTools())} />
          {!readOnly && currentTargetKey ? (
            <SheetRow
              title="适配手机宽度"
              detail={fitToPhone
                ? `已临时调整为 ${fittedGrid ? `${fittedGrid.columns}×${fittedGrid.rows}` : '手机尺寸'}，切换终端或退到后台时自动恢复电脑原宽度`
                : '临时把远端终端列宽与行数缩放到手机屏幕（适合全屏 TUI），离开自动恢复'}
              divided
              accessibilityLabel={`适配手机宽度：${fitToPhone ? '开' : '关'}`}
              selected={fitToPhone}
              onPress={() => setFitTargetKey(fitToPhone ? null : currentTargetKey)}
              trailing={
                <Switch
                  value={fitToPhone}
                  onValueChange={(value) => setFitTargetKey(value ? currentTargetKey : null)}
                  trackColor={{ false: colors.divider, true: colors.green }}
                  ios_backgroundColor={colors.divider}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                />
              }
            />
          ) : null}
          <SheetRow title="自动折行" detail={terminalWrap ? '按手机宽度折行，续行与上一行的正文对齐' : '保留电脑上的原始列宽，左右滑动查看'}
            divided
            accessibilityLabel={`自动折行：${terminalWrap ? '开' : '关'}`} selected={terminalWrap} onPress={() => setPrefs({ terminalWrap: !terminalWrap })}
            trailing={<Switch value={terminalWrap} onValueChange={value => setPrefs({ terminalWrap: value })} trackColor={{ false: colors.divider, true: colors.green }} ios_backgroundColor={colors.divider} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />} />
          <View style={styles.sizeRow}>
            <View style={styles.sizeText}>
              <Text style={styles.sizeTitle}>文字大小</Text>
              <Text style={styles.sizeDetail}>{fontSize} pt{columns ? ` · 每行 ${columns} 列` : ''} · 也可以双指缩放</Text>
            </View>
            <Pressable onPress={() => changeFontSize(-1)} disabled={fontSize <= FONT_SIZE_MIN} style={({ pressed }) => [styles.sizeButton, pressed && styles.pressed, fontSize <= FONT_SIZE_MIN && styles.chipBusy]}
              accessibilityRole="button" accessibilityLabel="缩小文字" accessibilityValue={{ text: `${fontSize} pt` }}><Text style={styles.sizeButtonText}>A−</Text></Pressable>
            <Pressable onPress={() => changeFontSize(1)} disabled={fontSize >= FONT_SIZE_MAX} style={({ pressed }) => [styles.sizeButton, pressed && styles.pressed, fontSize >= FONT_SIZE_MAX && styles.chipBusy]}
              accessibilityRole="button" accessibilityLabel="放大文字" accessibilityValue={{ text: `${fontSize} pt` }}><Text style={styles.sizeButtonText}>A+</Text></Pressable>
          </View>
        </> : null}
      </Sheet> : null}
    </KeyboardAvoidingView>
  );
}

/** An icon button in the desktop header; `title` is its tooltip. */
function HeaderButton({ icon, label, title, active, onPress }: { icon: IconName; label: string; title: string; active?: boolean; onPress: () => void }) {
  return <Pressable ref={hoverTitle(title)} onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityState={active === undefined ? undefined : { selected: active }}
    style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.headerButton, active && styles.headerButtonActive, (hovered || pressed) && styles.headerButtonHovered]}>
    <Icon name={icon} size={17} color={active ? colors.green : colors.inkDim} />
  </Pressable>;
}

/** The three ways to show a terminal: its conversation as a clean log or as chat, or the screen itself. */
const PRESENTATIONS = {
  clean: { title: '纯净', label: '纯净模式：只显示对话文字，工具调用折叠' },
  chat: { title: '对话', label: '对话模式' },
  terminal: { title: '终端', label: '终端模式' },
} as const;

/** Open file tabs per connection and workspace (the shared window for a guest). */
const NO_FILE_TABS = new FileTabsStore();
const fileTabSets = new WeakMap<RpcChannel, Map<string, FileTabsStore>>();
function fileTabsFor(channel: RpcChannel, key: string): FileTabsStore {
  let all = fileTabSets.get(channel);
  if (!all) fileTabSets.set(channel, all = new Map());
  let tabs = all.get(key);
  if (!tabs) {
    if (all.size >= 24) all.delete(all.keys().next().value!);
    all.set(key, tabs = new FileTabsStore(largeTextReader));
  }
  return tabs;
}

const FILE_KINDS: [RegExp, string, string][] = [
  [/\.pdf$/i, 'PDF', colors.red], [/\.(docx?|rtf|pages|odt)$/i, 'DOC', colors.blue], [/\.(xlsx?|csv|tsv|numbers|ods)$/i, 'XLS', colors.green],
  [/\.(pptx?|key|odp)$/i, 'PPT', colors.orange], [/\.(png|jpe?g|gif|webp|heic|svg|bmp|ico|avif)$/i, 'IMG', colors.magenta],
  [/\.html?$/i, 'HTML', colors.orange], [/\.(md|markdown|txt|tex|bib|log)$/i, 'TXT', colors.cyan],
];
const fileKindLabel = (name: string) => FILE_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? 'FILE';
const fileKindColor = (name: string) => FILE_KINDS.find(([pattern]) => pattern.test(name))?.[2] ?? colors.inkDim;

/** File trees per connection and terminal, so a terminal shown again keeps its open folders. */
type TerminalFiles = { tree: FileTreeStore };
const terminalFiles = new WeakMap<RpcChannel, Map<string, TerminalFiles>>();
function filesFor(channel: RpcChannel, key: string, source: () => FileSource): TerminalFiles {
  let all = terminalFiles.get(channel);
  if (!all) terminalFiles.set(channel, all = new Map());
  let files = all.get(key);
  if (!files) {
    if (all.size >= 24) all.delete(all.keys().next().value!);
    all.set(key, files = { tree: new FileTreeStore(source()) });
  }
  return files;
}

/**
 * ⌘W: closes the terminal on screen, after the same confirmation as its ×.
 * When it cannot be closed now (none open, read-only, a shared window's last
 * one, offline, another action running) it hides the window, as ⌘W did
 * before it closed terminals.
 */
function closeShownTerminal(machine: Machine, actions: SurfaceActions, onError: (message: string) => void): void {
  const target = machine.session.getState().target;
  const list = machine.workspaces.getState();
  const workspace = target ? list.workspaces.find((w) => w.id === target.workspaceId) ?? list.known.workspaces[target.workspaceId] : undefined;
  const surfaces = target ? list.surfaces[target.workspaceId] ?? list.known.surfaces[target.workspaceId] ?? [] : [];
  const surface = surfaces.find((s) => s.id === target?.surfaceId);
  if (!workspace || !surface || !canCloseTerminal(workspace, surfaces.length) || !machine.channel.isOpen || actions.getState().running !== null) {
    hideDesktopWindow();
    return;
  }
  void requestTerminalClose(machine, actions, workspace, surface, confirmClose).catch((error: unknown) => onError(describeError(error)));
}

const SEGMENT_SLOP = { top: 7, bottom: 7 };
// Chips are 30 pt; the slop reaches into the chip row's own padding (a
// scroll view clips touches outside its bounds).
const CHIP_SLOP = { top: 4, bottom: 4 };

const styles = StyleSheet.create({
  syncDot: { position: 'absolute', right: 4, top: 4, width: 7, height: 7, borderRadius: 4, borderWidth: 1, borderColor: colors.surface },
  quickAttentionDot: { position: 'absolute', right: 7, top: 7, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.yellow },
  layout: { flex: 1, flexDirection: 'row', backgroundColor: colors.canvas },
  presentation: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: colors.surfaceSunken },
  presentationTab: { borderRadius: 7, paddingHorizontal: 16, paddingVertical: 7 }, presentationSelected: { backgroundColor: colors.surfaceRaised },
  compactPresentationSelected: { backgroundColor: 'rgba(255, 255, 255, 0.16)' },
  presentationText: { color: colors.muted, fontSize: 12.5 }, presentationTextSelected: { color: colors.green, fontWeight: '600' },
  compactPresentationTextSelected: { color: colors.terminalText, fontWeight: '600' },
  chatHint: { flex: 1, textAlign: 'right', paddingRight: 8, color: colors.muted, fontSize: 11 },
  segment: { flexDirection: 'row', height: 30, padding: 2, borderRadius: 8, backgroundColor: colors.surface },
  segmentTab: { paddingHorizontal: 9, justifyContent: 'center', borderRadius: 13 },
  phoneScreen: { backgroundColor: colors.terminal },
  phoneTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingBottom: 6,
    backgroundColor: colors.terminal,
  },
  circleNavBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.10)',
  },
  tabCapsuleFlex: {
    flex: 1,
    minWidth: 0,
  },
  tabCapsule: {
    height: 34,
    borderRadius: 17,
    paddingHorizontal: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    overflow: 'hidden',
  },
  tabCapsuleFallback: {
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.11)',
  },
  capsuleKindMark: {
    color: colors.inkDim,
    fontSize: 10,
    fontWeight: '700',
    fontFamily: fonts.mono,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 5,
    backgroundColor: 'rgba(255, 255, 255, 0.09)',
    overflow: 'hidden',
  },
  capsuleTitle: {
    flex: 1,
    color: colors.terminalText,
    fontSize: 13.5,
    fontWeight: '600',
  },
  capsuleCount: {
    color: colors.muted,
    fontSize: 11,
    fontFamily: fonts.mono,
  },
  compactSegmentGlass: {
    height: 32,
    borderRadius: 16,
    padding: 2,
    overflow: 'hidden',
  },
  compactSegmentFallback: {
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.10)',
  },
  compactSegmentRow: {
    flex: 1,
    flexDirection: 'row',
  },
  floatingToastWrap: {
    position: 'absolute',
    top: 6,
    left: 12,
    right: 12,
    zIndex: 10,
    alignItems: 'center',
  },
  floatingToast: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    overflow: 'hidden',
  },
  floatingToastFallback: {
    backgroundColor: 'rgba(30, 32, 44, 0.95)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  floatingToastText: {
    flexShrink: 1,
    color: colors.ink,
    fontSize: 12.5,
    lineHeight: 17,
  },
  floatingToastAction: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: colors.terminalText,
  },
  floatingToastActionText: {
    color: colors.terminal,
    fontSize: 12,
    fontWeight: '600',
  },
  tabGridWrap: {
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 10,
    gap: 8,
  },
  tabSwitcherCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    paddingRight: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  tabSwitcherCardSelected: {
    backgroundColor: 'rgba(255, 255, 255, 0.10)',
    borderColor: 'rgba(255, 255, 255, 0.22)',
  },
  tabSwitcherMain: {
    flex: 1,
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  tabSwitcherKind: {
    color: colors.muted,
    fontSize: 10.5,
    fontWeight: '600',
    fontFamily: fonts.mono,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    overflow: 'hidden',
  },
  tabSwitcherKindAgent: {
    color: colors.terminalText,
    backgroundColor: 'rgba(255, 255, 255, 0.13)',
  },
  tabSwitcherTitle: {
    flex: 1,
    color: colors.inkDim,
    fontSize: 14.5,
  },
  tabSwitcherTitleSelected: {
    color: colors.terminalText,
    fontWeight: '600',
  },
  tabSwitcherNewBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  tabSwitcherNewText: {
    color: colors.terminalText,
    fontSize: 14,
    fontWeight: '600',
  },
  bottomChat: {
    backgroundColor: colors.terminal,
  },
  moreText: { color: colors.ink, fontSize: 20, lineHeight: 22, fontWeight: '700' },
  compactHeader: { paddingBottom: 6 },
  // The chip row's bottom padding replaces most of the header's, so the
  // chips' touch area grows without the header growing.
  headerWithChips: { paddingBottom: 2 },
  landscapeHeader: { paddingBottom: 2 },
  landscapeTitleRow: { paddingTop: 2 },
  landscapeTitle: { flexShrink: 1 },
  landscapeBanner: { paddingVertical: 4 },
  readOnly: { color: colors.yellow, padding: 12 },
  agentInputHint: { color: colors.yellow, fontSize: 12, lineHeight: 17, paddingHorizontal: 14, paddingVertical: 4 },
  landscapeReadOnly: { paddingVertical: 4 },
  compactBadges: { marginRight: 0 },
  compactChips: { paddingTop: 4, paddingBottom: 4 },
  sizeRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 54, paddingHorizontal: 18, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  sizeText: { flex: 1, gap: 2 },
  sizeTitle: { color: colors.ink, fontSize: 16 },
  sizeDetail: { color: colors.muted, fontSize: 12 },
  sizeButton: { width: 44, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceRaised },
  sizeButtonText: { color: colors.ink, fontSize: 15, fontWeight: '600' },
  screen: { flex: 1, backgroundColor: colors.canvas },
  header: {
    backgroundColor: colors.surfaceSunken,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.divider,
    paddingBottom: 8,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingTop: 4 },
  // Desktop window: one 40 pt row above the terminal.
  desktopHeader: { paddingBottom: 0 },
  desktopRow: { height: 47, flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 8 },
  desktopTabs: { flex: 1, minWidth: 0 },
  desktopTabsContent: { alignItems: 'center', gap: 6, paddingHorizontal: 10 },
  desktopEmpty: { color: colors.muted, fontSize: 13 },
  desktopTools: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 },
  desktopNewChip: { width: 30, paddingHorizontal: 0, justifyContent: 'center' },
  headerButton: { width: 30, height: 30, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  headerButtonHovered: { backgroundColor: colors.surfaceRaised },
  headerButtonActive: { backgroundColor: colors.surface },
  back: { width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: colors.surface },
  titleText: { flex: 1, gap: 2 },
  title: { color: colors.ink, fontSize: 15, fontWeight: '600' },
  subtitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  subtitle: { flexShrink: 1, color: colors.muted, fontSize: 12 },
  badges: { flexDirection: 'row', alignItems: 'center', gap: 6, marginRight: 8 },
  demoBadge: {
    color: colors.canvas,
    backgroundColor: colors.yellow,
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  chips: { gap: 6, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6 },
  terminalChip: { maxWidth: 230, height: 32, flexDirection: 'row', alignItems: 'center', borderRadius: 8, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  terminalChipLabel: { flexShrink: 1, height: 30, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
  chip: {
    maxWidth: 200,
    height: 30,
    paddingHorizontal: 12,
    justifyContent: 'center',
    borderRadius: 8,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  chipSelected: { backgroundColor: colors.surfaceRaised, borderColor: colors.green },
  chipBusy: { opacity: 0.6 },
  chipText: { flexShrink: 1, color: colors.muted, fontSize: 13 },
  chipTextSelected: { color: colors.ink, fontWeight: '600' },
  newChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, borderColor: colors.green },
  newChipPressed: { backgroundColor: colors.surfaceRaised },
  newChipIcon: { width: 14, height: 14, alignItems: 'center', justifyContent: 'center' },
  newChipSpinner: { transform: [{ scale: 0.7 }] },
  newChipText: { color: colors.green, fontSize: 13, fontWeight: '600' },
  actionError: { color: colors.red, fontSize: 12, lineHeight: 16, paddingHorizontal: 12, paddingTop: 6 },
  bannerRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surfaceRaised },
  banner: {
    flex: 1,
    color: colors.yellow,
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  bannerButton: { minHeight: 32, paddingHorizontal: 12, marginRight: 8, borderRadius: 8, justifyContent: 'center' },
  bannerButtonText: { color: colors.blue, fontSize: 13, fontWeight: '600' },
  terminal: { flex: 1 },
  desktopBody: { flex: 1, flexDirection: 'row' },
  fill: { flex: 1 },
  tabDivider: { width: StyleSheet.hairlineWidth, height: 18, marginHorizontal: 4, backgroundColor: colors.divider, alignSelf: 'center' },
  fileTabKind: { fontSize: 10, fontWeight: '700', fontFamily: fonts.mono, marginRight: 4 },
  previewTab: { fontStyle: 'italic' },
  desktopMain: { flex: 1, minWidth: 0 },
  desktopChatDock: { backgroundColor: colors.terminal },
  bottom: {
    backgroundColor: colors.surfaceSunken,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.divider,
  },
});

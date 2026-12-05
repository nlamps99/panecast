import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import * as Clipboard from '../platform/clipboard';
import { desktopBridge } from '../platform/desktop';
import { dropPath } from '../input/pathDrops';
import { formatSize, openSharedLink } from '../session/sharedFiles';
import { treeRows, type FileTreeStore, type TreeEntry } from '../session/fileTree';
import { describeError } from '../session/terminalSession';
import { useStore } from '../state/hooks';
import { clampFilesWidth } from '../state/prefs';
import { contextMenuProps, hoverTitle, useContextMenu, type ContextMenuItem, type MenuPoint } from './ContextMenu';
import { Icon } from './Icon';
import { canDragOutOfWindow, justDragged, pressFileRow, pressResizeHandle, secondClick, type PointerLike } from './fileDrag';
import { colors, fonts } from './theme';

/**
 * The desktop's file tree, right of the terminal, as VS Code's explorer:
 * folders open in place, a double click opens a file with this computer's
 * own app, and a file dragged onto the terminal or its input puts its path
 * there. Dragged past the window's edge, the Mac app hands the real file to
 * Finder, Mail or a chat app (fetched first when it is on another computer).
 *
 * A guest sees the shared folder only; the owner, the terminal's folder.
 */
type Props = {
  store: FileTreeStore;
  /** The header; the root folder's name when empty. */
  title: string;
  /** A shared window: paths are given relative to the shared folder, where the guest's Claude runs. */
  guest: boolean;
  /** The owner's app beside its own gateway: the files are on this Mac. */
  local: boolean;
  connected: boolean;
  width: number;
  onResize(width: number): void;
  onClose(): void;
  /** The owner's Git changes. */
  onShowChanges?: () => void;
};

const REFRESH_MS = 5000;
const INDENT = 12;

const KINDS: [RegExp, string][] = [
  [/\.pdf$/i, colors.red],
  [/\.(docx?|rtf|pages|odt)$/i, colors.blue],
  [/\.(xlsx?|csv|tsv|numbers|ods)$/i, colors.green],
  [/\.(pptx?|key|odp)$/i, colors.orange],
  [/\.(png|jpe?g|gif|webp|heic|svg|bmp|ico)$/i, colors.magenta],
  [/\.(md|markdown|txt|tex|bib|log)$/i, colors.cyan],
  [/\.(m?[jt]sx?|cjs|py|rs|go|swift|kt|java|rb|c|h|cpp|hpp|sh|json|ya?ml|toml|html?|css|sql)$/i, colors.yellow],
];
const fileColor = (name: string) => KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? colors.inkDim;
const extension = (name: string) => { const dot = name.lastIndexOf('.'); return dot > 0 && name.length - dot <= 6 ? name.slice(dot + 1).toUpperCase() : ''; };

function when(mtimeMs: number): string {
  const date = new Date(mtimeMs), pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function FileTreePanel({ store, title, guest, local, connected, width, onResize, onClose, onShowChanges }: Props) {
  const state = useStore(store);
  const menu = useContextMenu();
  const bridge = desktopBridge();

  useEffect(() => {
    if (!connected) return;
    void store.refresh();
    const timer = setInterval(() => { if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void store.refresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [store, connected]);

  /** The path written into the input: relative for a guest (the shared folder is where Claude runs), else absolute when known. */
  const pathFor = (entry: TreeEntry) => guest ? `./${entry.path}` : store.absolutePath(entry.path) ?? entry.path;

  const fail = (text: string, error: unknown) => store.say(`${text}：${describeError(error)}`, true);

  const open = async (entry: TreeEntry) => {
    if (entry.directory || store.getState().busy) return;
    const absolute = store.absolutePath(entry.path);
    if (local && absolute && bridge?.showLocalFile) {
      try { store.say((await bridge.showLocalFile(absolute, false)) ? `已打开 ${entry.name}` : `已在 Finder 中显示 ${entry.name}`); }
      catch (error) { fail(`没能打开 ${entry.name}`, error); }
      return;
    }
    store.setBusy(entry.path);
    store.say(`正在从${guest ? '对方' : ''}电脑取回 ${entry.name}${entry.size !== undefined ? `（${formatSize(entry.size)}）` : ''}…`);
    try { store.say(await openSharedLink(await store.source.link(entry.path))); }
    catch (error) { fail(`没能打开 ${entry.name}`, error); }
    finally { store.setBusy(null); }
  };

  const reveal = async (entry: TreeEntry) => {
    const absolute = store.absolutePath(entry.path);
    if (!absolute || !bridge?.showLocalFile) return;
    try { await bridge.showLocalFile(absolute, true); } catch (error) { fail('没能在 Finder 中显示', error); }
  };

  const insert = (entry: TreeEntry) => { if (!dropPath(pathFor(entry))) store.say('先选一个终端，再把文件拖进来', true); };

  const copy = async (text: string, done: string) => {
    try { store.say((await Clipboard.setStringAsync(text)) ? done : '复制失败', false); } catch { store.say('复制失败', true); }
  };

  const copyLink = async (entry: TreeEntry) => {
    store.setBusy(entry.path);
    try { const link = await store.source.link(entry.path); await copy(link.url, `已复制 ${entry.name} 的下载链接，1 小时内有效`); }
    catch (error) { fail('没能生成下载链接', error); }
    finally { store.setBusy(null); }
  };

  /** The file on this Mac, to drag out of the window. */
  const prepare = async (entry: TreeEntry): Promise<string | null> => {
    const absolute = store.absolutePath(entry.path);
    if (local && absolute) return absolute;
    if (entry.directory) { store.say('文件夹只能从这台电脑上直接拖出；可以拖里面的文件', true); return null; }
    if (!bridge?.fetchDragFile) return null;
    const key = `${entry.path}\n${entry.size ?? ''}\n${entry.mtimeMs ?? ''}`;
    const cached = store.fetchedCopy(key);
    if (cached) return cached;
    store.setBusy(entry.path);
    try {
      const link = await store.source.link(entry.path);
      const path = await bridge.fetchDragFile(link.url, link.name);
      store.keepCopy(key, path);
      return path;
    } finally { store.setBusy(null); }
  };

  const press = (entry: TreeEntry) => {
    if (justDragged()) return;
    if (entry.directory) { store.toggle(entry.path); return; }
    store.select(entry.path);
    if (secondClick(entry.path)) void open(entry);
  };

  const menuItems = (entry: TreeEntry): ContextMenuItem[] => {
    const here = local && store.absolutePath(entry.path) !== null && Boolean(bridge?.showLocalFile);
    return [
      ...(entry.directory ? [{ label: state.expanded[entry.path] ? '折叠' : '展开', onPress: () => store.toggle(entry.path) }]
        : [{ label: '打开', onPress: () => void open(entry), disabled: state.busy !== null }]),
      ...(here ? [{ label: '在 Finder 中显示', onPress: () => void reveal(entry) }] : []),
      'separator' as const,
      { label: '插入路径到输入框', onPress: () => insert(entry) },
      { label: '复制路径', onPress: () => void copy(pathFor(entry), '已复制路径') },
      ...(!entry.directory && !here ? [{ label: '复制下载链接', onPress: () => void copyLink(entry), disabled: state.busy !== null }] : []),
      ...(entry.directory ? ['separator' as const, { label: '刷新', onPress: () => void store.load(entry.path) }] : []),
    ];
  };

  const rows = treeRows(state);
  const heading = title || state.root?.split('/').filter(Boolean).pop() || '文件';
  const rootLoading = Boolean(state.loading['']) && !state.folders[''];
  return <View style={[styles.panel, { width }]} accessibilityLabel="文件">
    <ResizeHandle width={width} onResize={onResize} />
    <View style={styles.header}>
      <Text style={styles.title} numberOfLines={1} ref={hoverTitle(state.root ?? heading)}>{heading}</Text>
      {onShowChanges ? <HeaderButton label="改动" title="Git 改动" onPress={onShowChanges} /> : null}
      <HeaderButton label="↻" title="刷新" onPress={() => void store.refresh()} />
      <HeaderButton label="⊟" title="全部折叠" onPress={() => store.collapseAll()} />
      <Pressable onPress={onClose} ref={hoverTitle('关闭文件栏')} style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.headerButton, hovered && styles.rowHovered]}
        accessibilityRole="button" accessibilityLabel="关闭文件栏">
        <Icon name="close" size={11} color={colors.inkDim} />
      </Pressable>
    </View>
    {state.unavailable ? <Text style={styles.note}>{state.unavailable}</Text> : null}
    <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
      {rootLoading ? <ActivityIndicator color={colors.green} style={styles.loading} /> : null}
      {!rootLoading && state.folders['']?.entries.length === 0 ? <Text style={styles.note}>{guest ? '分享目录里还没有文件' : '这个文件夹是空的'}</Text> : null}
      {rows.map((item, index) => item.kind === 'note'
        ? <Text key={`note:${item.path}:${index}`} style={[styles.note, { paddingLeft: 24 + item.depth * INDENT }, item.error && styles.error]} numberOfLines={2}>{item.text}</Text>
        : <EntryRow key={item.entry.path} entry={item.entry} depth={item.depth} selected={state.selected === item.entry.path}
            expanded={Boolean(state.expanded[item.entry.path])} busy={state.busy === item.entry.path} onPress={press}
            onMenu={(point, entry) => { store.select(entry.path); menu.open(point, menuItems(entry)); }}
            onPointerDown={(event, entry) => pressFileRow(event, { label: entry.name, onDrop: () => insert(entry), prepare: () => prepare(entry),
              onMessage: (text: string, error?: boolean) => store.say(text, error) })} />)}
    </ScrollView>
    {state.message ? <Pressable onPress={() => store.dismiss()} accessibilityRole="button" accessibilityLabel="关闭提示">
      <Text style={[styles.message, state.message.error && styles.error]} numberOfLines={3}>{state.message.text}</Text>
    </Pressable> : null}
    <Text style={styles.hint} numberOfLines={2}>双击打开 · 拖到终端插入路径{canDragOutOfWindow() ? ' · 拖出窗口保存文件' : ''}</Text>
    {menu.element}
  </View>;
}

/** `onPointerDown` for a view on the web, where React Native's types expect its own event. */
const pointerDown = (handler: (event: PointerLike) => void): object => ({ onPointerDown: handler });

type EntryRowProps = { entry: TreeEntry; depth: number; selected: boolean; expanded: boolean; busy: boolean;
  onPress(entry: TreeEntry): void; onMenu(point: MenuPoint, entry: TreeEntry): void; onPointerDown(event: PointerLike, entry: TreeEntry): void };

function EntryRow({ entry, depth, selected, expanded, busy, onPress, onMenu, onPointerDown }: EntryRowProps) {
  const detail = [entry.path, entry.size !== undefined ? formatSize(entry.size) : '', entry.mtimeMs ? when(entry.mtimeMs) : ''].filter(Boolean).join(' · ');
  return <View ref={hoverTitle(detail)} {...contextMenuProps((point) => onMenu(point, entry))} {...pointerDown((event) => onPointerDown(event, entry))}>
    <Pressable onPress={() => onPress(entry)} accessibilityRole="button" accessibilityLabel={entry.directory ? `${expanded ? '折叠' : '展开'}文件夹 ${entry.name}` : `文件 ${entry.name}，双击打开`}
      accessibilityState={{ selected, expanded: entry.directory ? expanded : undefined }}
      style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.row, { paddingLeft: 8 + depth * INDENT }, hovered && styles.rowHovered, selected && styles.rowSelected]}>
      <Text style={styles.chevron} selectable={false}>{entry.directory ? (expanded ? '▾' : '▸') : ''}</Text>
      {entry.directory ? <View style={styles.iconBox}><Icon name="folder" size={13} color={colors.blue} /></View>
        : busy ? <ActivityIndicator size="small" color={colors.green} style={styles.spinner} />
        : <Text style={[styles.badge, { color: fileColor(entry.name) }]} selectable={false} numberOfLines={1}>{extension(entry.name) || '·'}</Text>}
      <Text style={styles.name} numberOfLines={1} selectable={false}>{entry.name}</Text>
    </Pressable>
  </View>;
}

function HeaderButton({ label, title, onPress }: { label: string; title: string; onPress(): void }) {
  return <Pressable onPress={onPress} ref={hoverTitle(title)} accessibilityRole="button" accessibilityLabel={title}
    style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.headerButton, hovered && styles.rowHovered]}>
    <Text style={styles.headerButtonText} selectable={false}>{label}</Text>
  </Pressable>;
}

/** The panel's left edge: dragged to make the tree wider or narrower. */
function ResizeHandle({ width, onResize }: { width: number; onResize(width: number): void }) {
  const [active, setActive] = useState(false);
  return <View style={[styles.resize, active && styles.resizeActive]} accessibilityLabel="拖动调整文件栏宽度"
    {...pointerDown((event) => pressResizeHandle(event, width, (next) => onResize(clampFilesWidth(next)), setActive))} />;
}

const styles = StyleSheet.create({
  panel: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.divider, backgroundColor: colors.surfaceSunken },
  resize: { position: 'absolute', left: -3, top: 0, bottom: 0, width: 6, zIndex: 2, cursor: 'col-resize' } as object,
  resizeActive: { backgroundColor: colors.blue, opacity: 0.6 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 12, paddingRight: 6, height: 34,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  title: { flex: 1, color: colors.inkDim, fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  headerButton: { minWidth: 24, height: 24, paddingHorizontal: 5, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  headerButtonText: { color: colors.inkDim, fontSize: 13 },
  list: { flex: 1 },
  listContent: { paddingVertical: 4 },
  loading: { marginTop: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 24, paddingRight: 8, cursor: 'default' } as object,
  rowHovered: { backgroundColor: colors.surfaceRaised },
  rowSelected: { backgroundColor: '#2f3a5c' },
  chevron: { width: 12, color: colors.inkDim, fontSize: 12, textAlign: 'center' },
  iconBox: { width: 26, alignItems: 'center' },
  badge: { width: 26, fontSize: 8, fontWeight: '700', fontFamily: fonts.mono, textAlign: 'center' },
  spinner: { width: 26, transform: [{ scale: 0.6 }] },
  name: { flex: 1, color: colors.ink, fontSize: 13 },
  note: { color: colors.muted, fontSize: 12, paddingHorizontal: 12, paddingVertical: 4 },
  error: { color: colors.red },
  message: { color: colors.inkDim, fontSize: 12, paddingHorizontal: 12, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  hint: { color: colors.muted, fontSize: 11, paddingHorizontal: 12, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
});

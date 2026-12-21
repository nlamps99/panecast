import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';

import { desktopBridge } from '../platform/desktop';
import { matchTerminals, nextAttention, type AttentionKind } from '../session/attention';
import { SurfaceActions } from '../session/surfaceActions';
import { canManage } from '../session/surfaces';
import { activityKey } from '../session/terminalActivity';
import { appStore } from '../state/appStore';
import { useAttention, type AttentionRow, type TerminalRow } from '../state/attention';
import { openPointer, openSurface, showWorkspaces, type TerminalPointer } from '../state/navigation';
import { terminalPresentations } from '../state/terminalPresentation';
import { emitDesktopCommand, shortcutLabel } from './desktopShell';
import { clearNotice, setQuickOpen, showNotice, useQuickOpen } from './quickOpenState';
import { TerminalActivityBadge } from './TerminalActivityBadge';
import { colors, fonts } from './theme';

type Row = { key: string; pointer: TerminalPointer; title: string; workspaceTitle: string; computerName: string; kind?: AttentionKind };

export type QuickActionId =
  | 'nextAttention'
  | 'newTerminal'
  | 'newWorkspace'
  | 'projectFiles'
  | 'modeClean'
  | 'modeChat'
  | 'modeTerminal';

export type QuickActionContext = {
  waitingCount: number;
  hasTarget: boolean;
  canCreateTerminal: boolean;
  canCreateWorkspace: boolean;
  shared: boolean;
};

export type QuickActionItem = {
  id: QuickActionId;
  title: string;
  detail: string;
  keywords: string;
  chipLabel: string;
  accent?: 'question' | 'green' | 'blue';
};

type PaletteEntry =
  | { entryKind: 'action'; key: string; action: QuickActionItem }
  | { entryKind: 'terminal'; key: string; row: Row };

const ROW_HEIGHT = 46;
const LIMIT = 60;
const LABELS: Record<AttentionKind, string> = { question: '等你回答', result: '新结果', running: '运行中' };

/**
 * What ⌘K lists: what wants the person on every computer (questions, new
 * results, running turns), then the terminals of the computer on screen:
 * recent visits first, then the sidebar's order (state/attention.ts). The
 * terminal on screen (`current`) goes last, so ⌘K then Enter goes back to the
 * one visited before it.
 */
export function quickOpenRows(attention: readonly AttentionRow[], terminals: readonly TerminalRow[], current?: CurrentTerminal | null): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  const id = (computerId: string | null, workspaceId: string, surfaceId: string | null) => `${computerId ?? ''}|${surfaceId ? activityKey({ workspaceId, surfaceId }) : workspaceId}`;
  for (const entry of attention) {
    const key = id(entry.computerId, entry.workspaceId, entry.surfaceId);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ key, kind: entry.kind, pointer: entry, computerName: entry.computerName,
      title: entry.surfaceId ? entry.title : entry.workspaceTitle, workspaceTitle: entry.surfaceId ? entry.workspaceTitle : '整个工作区' });
  }
  for (const terminal of terminals) {
    const key = id(terminal.computerId, terminal.workspaceId, terminal.surfaceId);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ key, pointer: terminal, title: terminal.title, workspaceTitle: terminal.workspaceTitle, computerName: terminal.computerName });
  }
  if (!current) return rows;
  const here = (row: Row) => row.pointer.computerId === current.computerId && row.pointer.workspaceId === current.workspaceId && row.pointer.surfaceId === current.surfaceId;
  return [...rows.filter((row) => !here(row)), ...rows.filter(here)];
}

/** Quick commands available in the mobile & desktop command palette. */
export function quickOpenActions(context: QuickActionContext, query = ''): QuickActionItem[] {
  const all: QuickActionItem[] = [];
  if (context.waitingCount > 0) {
    all.push({
      id: 'nextAttention',
      title: `跳到下一个待处理终端（${context.waitingCount}）`,
      detail: '按等待时间打开等你回答或刚出新结果的终端',
      keywords: '待处理 下一个 等你回答 新结果 跳转 attention next jump',
      chipLabel: `待处理 (${context.waitingCount})`,
      accent: 'question',
    });
  }
  if (context.canCreateTerminal) {
    all.push({
      id: 'newTerminal',
      title: '新建终端',
      detail: '在当前工作区里新开一个终端标签',
      keywords: '新建终端 新终端 打开新终端 new terminal tab',
      chipLabel: '+ 新建终端',
      accent: 'green',
    });
  }
  if (context.canCreateWorkspace) {
    all.push({
      id: 'newWorkspace',
      title: '新建工作区',
      detail: '在当前电脑上创建一个新工作区',
      keywords: '新建工作区 新工作区 new workspace',
      chipLabel: '+ 新建工作区',
      accent: 'green',
    });
  }
  if (context.hasTarget) {
    all.push({
      id: 'projectFiles',
      title: context.shared ? '查看分享目录文件' : '打开项目文件与 Git 改动',
      detail: context.shared ? '浏览并取回分享目录里的文件' : '浏览终端所在目录文件与分文件 Git Diff',
      keywords: '文件 目录 项目 git diff 改动 差异 files changes',
      chipLabel: context.shared ? '分享文件' : '文件 · Git',
      accent: 'blue',
    });
    all.push(
      {
        id: 'modeClean',
        title: '切换到纯净视图',
        detail: '隐藏工具过程，只看对话正文与待决定项',
        keywords: '纯净 视图 模式 切换 clean view mode',
        chipLabel: '纯净视图',
      },
      {
        id: 'modeChat',
        title: '切换到对话视图',
        detail: '以聊天时间线查看对话与工具调用',
        keywords: '对话 聊天 视图 模式 切换 chat view mode',
        chipLabel: '对话视图',
      },
      {
        id: 'modeTerminal',
        title: '切换到终端视图',
        detail: '查看原始终端字符屏幕与完整快捷键栏',
        keywords: '终端 原始 视图 模式 切换 terminal raw tui view mode',
        chipLabel: '终端视图',
      },
    );
  }
  const trimmed = query.trim();
  if (!trimmed) return all;
  const commandPrefix = trimmed.startsWith('>') ? trimmed.slice(1).trim() : trimmed;
  if (trimmed.startsWith('>') && !commandPrefix) return all;
  const words = commandPrefix.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  return all.filter((item) => {
    const haystack = `${item.title} ${item.detail} ${item.keywords}`.toLocaleLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

type CurrentTerminal = { computerId: string | null; workspaceId: string; surfaceId: string };
/** The terminal on screen when ⌘K opened. */
function currentTerminal(): CurrentTerminal | null {
  const machine = appStore.getState().machine;
  const target = machine?.session.getState().target;
  return machine && target ? { computerId: machine.computer?.id ?? null, ...target } : null;
}

function currentActionContext(waitingCount: number): QuickActionContext {
  const machine = appStore.getState().machine;
  if (!machine) {
    return { waitingCount, hasTarget: false, canCreateTerminal: false, canCreateWorkspace: false, shared: false };
  }
  const target = machine.session.getState().target;
  const wsState = machine.workspaces.getState();
  const workspace = target ? (wsState.workspaces.find((w) => w.id === target.workspaceId) ?? wsState.known.workspaces[target.workspaceId]) : undefined;
  const selectedWindow = wsState.windows.find((w) => w.id === wsState.selectedWindowId);
  const readOnly = workspace?.access === 'read';
  return {
    waitingCount,
    hasTarget: Boolean(target),
    canCreateTerminal: Boolean(target) && !readOnly,
    canCreateWorkspace: canManage(selectedWindow),
    shared: Boolean(machine.computer?.share),
  };
}

/** ⌘K / mobile command palette and short notices; mounted once in root layout. */
export function QuickOpen() {
  const { open, notice } = useQuickOpen();
  return <>
    {open ? <QuickOpenPanel /> : null}
    {notice ? <Notice key={notice.seq} text={notice.text} seq={notice.seq} /> : null}
  </>;
}

function Notice({ text, seq }: { text: string; seq: number }) {
  useEffect(() => {
    const timer = setTimeout(() => clearNotice(seq), 2500);
    return () => clearTimeout(timer);
  }, [seq]);
  return <View pointerEvents="none" style={styles.noticeBox}><Text style={styles.notice} accessibilityLiveRegion="polite">{text}</Text></View>;
}

function QuickOpenPanel() {
  const desktop = desktopBridge() !== null;
  const { rows: attention, terminals } = useAttention();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [current] = useState(currentTerminal);
  const list = useRef<ScrollViewInstance>(null);

  const waitingCount = attention.filter((e) => e.kind !== 'running').length;
  const actionContext = currentActionContext(waitingCount);
  const chipActions = quickOpenActions(actionContext, '');
  const trimmed = query.trim();
  const matchedActions = trimmed ? quickOpenActions(actionContext, trimmed) : [];
  const commandOnly = trimmed.startsWith('>');
  const matchedRows = commandOnly ? [] : matchTerminals(quickOpenRows(attention, terminals, current), query).slice(0, LIMIT);

  const entries: PaletteEntry[] = [
    ...matchedActions.map((action): PaletteEntry => ({ entryKind: 'action', key: `action:${action.id}`, action })),
    ...matchedRows.map((row): PaletteEntry => ({ entryKind: 'terminal', key: row.key, row })),
  ];
  const computers = new Set(matchedRows.map((row) => row.computerName)).size;
  const at = Math.min(index, Math.max(0, entries.length - 1));

  const close = () => setQuickOpen(false);
  const chooseRow = (row: Row) => {
    close();
    void openPointer(row.pointer).catch((error: unknown) => showNotice(error instanceof Error ? error.message : '没能打开这个终端'));
  };
  const runAction = (actionId: QuickActionId) => {
    close();
    if (actionId === 'nextAttention') {
      const next = nextAttention(attention, current);
      if (!next) { showNotice('当前没有待处理的终端'); return; }
      void openPointer(next).catch((error: unknown) => showNotice(error instanceof Error ? error.message : '没能打开这个终端'));
      return;
    }
    const machine = appStore.getState().machine;
    const target = machine?.session.getState().target ?? null;
    const computerId = machine?.computer?.id ?? null;
    if (actionId === 'newWorkspace') {
      if (!desktop) showWorkspaces?.();
      setTimeout(() => emitDesktopCommand({ kind: 'newWorkspace' }), desktop ? 0 : 60);
      return;
    }
    if (!machine || !target) {
      showNotice('请先打开一个终端');
      return;
    }
    if (actionId === 'newTerminal') {
      const surfaceActions = new SurfaceActions(machine);
      void surfaceActions.create(target.workspaceId).then(() => {
        const nextTarget = machine.session.getState().target ?? target;
        openSurface(machine, nextTarget.workspaceId, nextTarget.surfaceId);
      }).catch((error: unknown) => showNotice(error instanceof Error ? error.message : '无法新建终端'));
      return;
    }
    if (actionId === 'projectFiles') {
      openSurface(machine, target.workspaceId, target.surfaceId);
      setTimeout(() => emitDesktopCommand({ kind: 'projectFiles' }), 40);
      return;
    }
    const mode = actionId === 'modeClean' ? 'clean' : actionId === 'modeChat' ? 'chat' : 'terminal';
    terminalPresentations().choose(computerId ?? 'demo', target.surfaceId, mode);
    emitDesktopCommand({ kind: 'presentation', mode });
    openSurface(machine, target.workspaceId, target.surfaceId);
  };

  const chooseEntry = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    if (entry.entryKind === 'action') runAction(entry.action.id);
    else chooseRow(entry.row);
  };

  const move = (step: number) => {
    if (!entries.length) return;
    const next = (at + step + entries.length) % entries.length;
    setIndex(next);
    list.current?.scrollTo({ y: Math.max(0, (next - 6) * ROW_HEIGHT), animated: false });
  };
  const onKeyPress = (event: { nativeEvent: { key: string; isComposing?: boolean; keyCode?: number }; preventDefault?: () => void }) => {
    const { key, isComposing, keyCode } = event.nativeEvent;
    if (isComposing || keyCode === 229) return;
    if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault?.(); move(key === 'ArrowDown' ? 1 : -1); }
    else if (key === 'Escape') { event.preventDefault?.(); close(); }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.layer}>
      <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="关闭快速打开" />
      <View style={[styles.panel, !desktop && styles.mobilePanel]} accessibilityRole="search" testID="quick-open">
        <View style={styles.inputRow}>
          <TextInput
            autoFocus
            value={query}
            onChangeText={(text) => { setQuery(text); setIndex(0); list.current?.scrollTo({ y: 0, animated: false }); }}
            onKeyPress={onKeyPress}
            onSubmitEditing={() => chooseEntry(entries[at])}
            placeholder={desktop ? '输入终端、工作区或 > 命令，回车执行' : '搜索全部电脑的终端，或输入 > 命令'}
            placeholderTextColor={colors.muted}
            style={styles.input}
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel="快速打开终端与命令面板"
            blurOnSubmit={false}
          />
          {!desktop ? (
            <Pressable onPress={close} hitSlop={8} style={({ pressed }) => [styles.closePill, pressed && styles.rowActive]} accessibilityRole="button" accessibilityLabel="关闭命令面板">
              <Text style={styles.closePillText}>关闭</Text>
            </Pressable>
          ) : null}
        </View>
        {!trimmed && chipActions.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={styles.chipsScroll} contentContainerStyle={styles.chipsRow}>
            {chipActions.map((action) => (
              <Pressable
                key={action.id}
                onPress={() => runAction(action.id)}
                style={({ pressed }) => [
                  styles.actionChip,
                  action.accent === 'question' && styles.actionChipQuestion,
                  action.accent === 'green' && styles.actionChipGreen,
                  action.accent === 'blue' && styles.actionChipBlue,
                  pressed && styles.rowActive,
                ]}
                accessibilityRole="button"
                accessibilityLabel={action.title}
              >
                <Text
                  style={[
                    styles.actionChipText,
                    action.accent === 'question' && styles.kindQuestion,
                    action.accent === 'green' && styles.kind,
                    action.accent === 'blue' && styles.kindResult,
                  ]}
                >
                  {action.chipLabel}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        <ScrollView ref={list} style={[styles.list, !desktop && styles.mobileList]} keyboardShouldPersistTaps="handled">
          {entries.map((entry, i) => entry.entryKind === 'action' ? (
            <Pressable
              key={entry.key}
              onPress={() => runAction(entry.action.id)}
              onHoverIn={() => setIndex(i)}
              style={[styles.row, i === at && styles.rowActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: i === at }}
              accessibilityLabel={`${entry.action.title}，${entry.action.detail}`}
            >
              <View style={styles.commandMark}><Text style={styles.commandMarkText}>⌘</Text></View>
              <View style={styles.names}>
                <Text style={styles.title} numberOfLines={1}>{entry.action.title}</Text>
                <Text style={styles.detail} numberOfLines={1}>{entry.action.detail}</Text>
              </View>
              <Text style={styles.commandBadge}>命令</Text>
            </Pressable>
          ) : (
            <Pressable
              key={entry.key}
              onPress={() => chooseRow(entry.row)}
              onHoverIn={() => setIndex(i)}
              style={[styles.row, i === at && styles.rowActive]}
              accessibilityRole="button"
              accessibilityState={{ selected: i === at }}
              accessibilityLabel={`${entry.row.title}，${entry.row.workspaceTitle}${entry.row.kind ? `，${LABELS[entry.row.kind]}` : ''}`}
            >
              <View style={styles.mark}><TerminalActivityBadge attention={entry.row.kind} /></View>
              <View style={styles.names}>
                <Text style={styles.title} numberOfLines={1}>{entry.row.title}</Text>
                <Text style={styles.detail} numberOfLines={1}>{computers > 1 ? `${entry.row.computerName} · ` : ''}{entry.row.workspaceTitle}</Text>
              </View>
              {entry.row.kind ? <Text style={[styles.kind, entry.row.kind === 'question' && styles.kindQuestion, entry.row.kind === 'result' && styles.kindResult]}>{LABELS[entry.row.kind]}</Text> : null}
            </Pressable>
          ))}
          {entries.length ? null : <Text style={styles.empty}>{trimmed ? '没有匹配的终端或命令' : '还没有可以打开的终端'}</Text>}
        </ScrollView>
        {desktop ? (
          <Text style={styles.footer}>↑↓ 选择 · 回车打开 · esc 关闭 · 输入 &gt; 查看全部命令 · {shortcutLabel('J')} 下一个等你处理的终端</Text>
        ) : (
          <Text style={styles.footer}>跨电脑搜索终端 · 点上方快捷按钮或输入 &gt; 执行命令</Text>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000, alignItems: 'center' },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.52)' },
  panel: {
    marginTop: 72,
    width: 560,
    maxWidth: '92%',
    maxHeight: '74%',
    borderRadius: 22,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: 12 },
    elevation: 14,
  },
  mobilePanel: { marginTop: Platform.OS === 'ios' ? 58 : 38, width: '94%', maxWidth: 520, maxHeight: '82%', borderRadius: 22 },
  inputRow: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider, paddingRight: 12 },
  input: { flex: 1, paddingHorizontal: 18, paddingVertical: 15, fontSize: 15.5, color: colors.ink },
  closePill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: colors.surfaceRaised },
  closePillText: { color: colors.inkDim, fontSize: 13, fontWeight: '600' },
  chipsScroll: { flexGrow: 0, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  chipsRow: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 14, paddingVertical: 9 },
  actionChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 15, backgroundColor: colors.surfaceSunken, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  actionChipQuestion: { borderColor: colors.yellow, backgroundColor: 'rgba(251, 191, 36, 0.12)' },
  actionChipGreen: { borderColor: colors.green, backgroundColor: 'rgba(52, 211, 153, 0.10)' },
  actionChipBlue: { borderColor: colors.blue, backgroundColor: 'rgba(96, 165, 250, 0.10)' },
  actionChipText: { color: colors.inkDim, fontSize: 12.5, fontWeight: '600' },
  list: { flexGrow: 0, maxHeight: ROW_HEIGHT * 8.5 },
  mobileList: { maxHeight: ROW_HEIGHT * 7 },
  row: { height: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 16 },
  rowActive: { backgroundColor: colors.surfaceRaised },
  mark: { width: 18, alignItems: 'center' },
  commandMark: { width: 22, height: 22, borderRadius: 7, backgroundColor: colors.surfaceRaised, alignItems: 'center', justifyContent: 'center' },
  commandMarkText: { color: colors.ink, fontFamily: fonts.mono, fontSize: 11, fontWeight: '700' },
  commandBadge: { color: colors.muted, fontSize: 11, fontFamily: fonts.mono },
  names: { flex: 1, minWidth: 0 },
  title: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  detail: { color: colors.muted, fontSize: 11.5, marginTop: 1 },
  kind: { color: colors.green, fontSize: 11.5, fontWeight: '600' },
  kindQuestion: { color: colors.yellow },
  kindResult: { color: colors.blue },
  empty: { color: colors.muted, fontSize: 13.5, padding: 18, textAlign: 'center' },
  footer: { color: colors.muted, fontSize: 11.5, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  noticeBox: { position: 'absolute', top: Platform.OS === 'ios' ? 54 : 18, left: 0, right: 0, alignItems: 'center', zIndex: 1001 },
  notice: { color: colors.ink, backgroundColor: colors.surfaceRaised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderRadius: 18,
    paddingHorizontal: 16, paddingVertical: 8, fontSize: 13, fontWeight: '500', overflow: 'hidden' },
});

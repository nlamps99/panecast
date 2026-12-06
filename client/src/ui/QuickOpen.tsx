import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native';

import { matchTerminals, type AttentionKind } from '../session/attention';
import { activityKey } from '../session/terminalActivity';
import { appStore } from '../state/appStore';
import { useAttention, type AttentionRow, type TerminalRow } from '../state/attention';
import { openPointer, type TerminalPointer } from '../state/navigation';
import { shortcutLabel } from './desktopShell';
import { clearNotice, setQuickOpen, showNotice, useQuickOpen } from './quickOpenState';
import { TerminalActivityBadge } from './TerminalActivityBadge';
import { colors } from './theme';

type Row = { key: string; pointer: TerminalPointer; title: string; workspaceTitle: string; computerName: string; kind?: AttentionKind };

const ROW_HEIGHT = 44;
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

type CurrentTerminal = { computerId: string | null; workspaceId: string; surfaceId: string };
/** The terminal on screen when ⌘K opened. */
function currentTerminal(): CurrentTerminal | null {
  const machine = appStore.getState().machine;
  const target = machine?.session.getState().target;
  return machine && target ? { computerId: machine.computer?.id ?? null, ...target } : null;
}

/** ⌘K's panel and the window's short notices; mounted once in the desktop's root layout. */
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
  const { rows: attention, terminals } = useAttention();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [current] = useState(currentTerminal);
  const list = useRef<ScrollViewInstance>(null);
  const rows = matchTerminals(quickOpenRows(attention, terminals, current), query).slice(0, LIMIT);
  const computers = new Set(rows.map((row) => row.computerName)).size;
  const at = Math.min(index, Math.max(0, rows.length - 1));

  const close = () => setQuickOpen(false);
  const choose = (row: Row | undefined) => {
    if (!row) return;
    close();
    void openPointer(row.pointer).catch((error: unknown) => showNotice(error instanceof Error ? error.message : '没能打开这个终端'));
  };
  const move = (step: number) => {
    if (!rows.length) return;
    const next = (at + step + rows.length) % rows.length;
    setIndex(next);
    // Keep the chosen row in view: the list shows about eight rows.
    list.current?.scrollTo({ y: Math.max(0, (next - 6) * ROW_HEIGHT), animated: false });
  };
  const onKeyPress = (event: { nativeEvent: { key: string; isComposing?: boolean; keyCode?: number }; preventDefault?: () => void }) => {
    const { key, isComposing, keyCode } = event.nativeEvent;
    // Keys that pick or cancel a Chinese input method's candidates are the input method's.
    if (isComposing || keyCode === 229) return;
    if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault?.(); move(key === 'ArrowDown' ? 1 : -1); }
    else if (key === 'Escape') { event.preventDefault?.(); close(); }
  };

  return <View style={styles.layer}>
    <Pressable style={styles.backdrop} onPress={close} accessibilityLabel="关闭快速打开" />
    <View style={styles.panel} accessibilityRole="search" testID="quick-open">
      <TextInput autoFocus value={query} onChangeText={(text) => { setQuery(text); setIndex(0); list.current?.scrollTo({ y: 0, animated: false }); }}
        onKeyPress={onKeyPress} onSubmitEditing={() => choose(rows[at])} placeholder="输入终端或工作区名称，回车打开" placeholderTextColor={colors.muted}
        style={styles.input} autoCorrect={false} autoCapitalize="none" accessibilityLabel="快速打开终端" blurOnSubmit={false} />
      <ScrollView ref={list} style={styles.list} keyboardShouldPersistTaps="handled">
        {rows.map((row, i) => <Pressable key={row.key} onPress={() => choose(row)} onHoverIn={() => setIndex(i)}
          style={[styles.row, i === at && styles.rowActive]} accessibilityRole="button" accessibilityState={{ selected: i === at }}
          accessibilityLabel={`${row.title}，${row.workspaceTitle}${row.kind ? `，${LABELS[row.kind]}` : ''}`}>
          <View style={styles.mark}><TerminalActivityBadge attention={row.kind} /></View>
          <View style={styles.names}>
            <Text style={styles.title} numberOfLines={1}>{row.title}</Text>
            <Text style={styles.detail} numberOfLines={1}>{computers > 1 ? `${row.computerName} · ` : ''}{row.workspaceTitle}</Text>
          </View>
          {row.kind ? <Text style={[styles.kind, row.kind === 'question' && styles.kindQuestion, row.kind === 'result' && styles.kindResult]}>{LABELS[row.kind]}</Text> : null}
        </Pressable>)}
        {rows.length ? null : <Text style={styles.empty}>{query.trim() ? '没有匹配的终端' : '还没有可以打开的终端'}</Text>}
      </ScrollView>
      <Text style={styles.footer}>↑↓ 选择 · 回车打开 · esc 关闭 · {shortcutLabel('J')} 下一个等你处理的终端</Text>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000, alignItems: 'center' },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.35)' },
  panel: { marginTop: 72, width: 560, maxWidth: '92%', maxHeight: '70%', borderRadius: 12, overflow: 'hidden', backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, shadowColor: '#000', shadowOpacity: 0.45, shadowRadius: 24, shadowOffset: { width: 0, height: 10 } },
  input: { paddingHorizontal: 16, paddingVertical: 14, fontSize: 15, color: colors.ink, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  list: { flexGrow: 0, maxHeight: ROW_HEIGHT * 9 },
  row: { height: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  rowActive: { backgroundColor: colors.surfaceRaised },
  mark: { width: 14, alignItems: 'center' },
  names: { flex: 1, minWidth: 0 },
  title: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  detail: { color: colors.muted, fontSize: 11, marginTop: 2 },
  kind: { color: colors.green, fontSize: 11 },
  kindQuestion: { color: colors.yellow },
  kindResult: { color: colors.blue },
  empty: { color: colors.muted, fontSize: 13, padding: 16 },
  footer: { color: colors.muted, fontSize: 11, paddingHorizontal: 14, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  noticeBox: { position: 'absolute', top: 14, left: 0, right: 0, alignItems: 'center', zIndex: 1001 },
  notice: { color: colors.ink, backgroundColor: colors.surfaceRaised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderRadius: 16,
    paddingHorizontal: 14, paddingVertical: 7, fontSize: 13, overflow: 'hidden' },
});

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { cleanTimeline, currentActivity, toolOutput, type CleanRow, type CleanTool } from '../session/cleanTimeline';
import type { TerminalConversationStore } from '../session/terminalConversation';
import type { TerminalSession } from '../session/terminalSession';
import { terminalDecision, terminalPrompt } from '../session/terminalPrompt';
import { useStore } from '../state/hooks';
import { plainTerminalRows } from '../terminal/textTools';
import { MarkdownLite } from './MarkdownLite';
import { TerminalDecisionCard } from './TerminalDecisionCard';
import { colors, fonts } from './theme';

/**
 * 纯净: the terminal's conversation as a clean log, for Claude (and Codex)
 * terminals. What the person said, what the agent wrote, and each run of
 * tool calls folded into one dim line that opens into one line per call,
 * each opening into its output. What Claude Code itself puts into the
 * conversation (task notifications, reminders, command echoes) is left out.
 * Questions and permission prompts show as in the chat view.
 */
const EMPTY: ReadonlySet<string> = new Set();
const OUTPUT_LINES = 40;
const LINK_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };

export function TerminalCleanView({ store, session, connected, onShowTerminal, readOnly = false, active = true }: {
  store: TerminalConversationStore; session: TerminalSession; connected: boolean; onShowTerminal(): void; readOnly?: boolean; active?: boolean;
}) {
  const state = useStore(store);
  const terminal = useStore(session);
  const list = useRef<FlatList<CleanRow>>(null);
  const identity = `${state.target?.workspaceId}:${state.target?.surfaceId}:${state.conversationId}:${state.generation}`;
  const [open, setOpen] = useState<{ identity: string; keys: ReadonlySet<string> }>({ identity, keys: EMPTY });
  const [away, setAway] = useState({ identity, value: false });
  const opened = open.identity === identity ? open.keys : EMPTY;
  const toggle = (key: string) => setOpen((current) => {
    const next = new Set(current.identity === identity ? current.keys : EMPTY);
    if (next.has(key)) next.delete(key); else next.add(key);
    return { identity, keys: next };
  });
  const rows = useMemo(() => cleanTimeline(state.items).reverse(), [state.items]);
  const live = state.available && !terminal.fromCache;
  const prompt = live ? terminalPrompt(plainTerminalRows(terminal.screen.rows)) : null;
  const decision = live ? terminalDecision(plainTerminalRows(terminal.screen.rows)) : null;
  const lastSubmission = state.submissions.at(-1)?.id;
  useEffect(() => { if (lastSubmission) list.current?.scrollToOffset({ offset: 0, animated: true }); }, [lastSubmission]);
  const isAway = away.identity === identity && away.value;

  return <View style={styles.container} testID="terminal-clean">
    {state.error ? <View style={styles.notice}><Text style={styles.error}>{state.error}</Text>
      <Pressable onPress={() => void store.refresh()} accessibilityRole="button" hitSlop={LINK_SLOP}><Text style={styles.link}>重试读取</Text></Pressable></View> : null}
    {decision ? <TerminalDecisionCard key={decision.id} decision={decision} screen={terminal.screen} session={session}
      enabled={active && connected && !readOnly && !terminal.input.busy && !state.blocked} onShowTerminal={onShowTerminal} /> : prompt ? <View style={styles.prompt}>
      <Text style={styles.promptTitle}>终端等待选择</Text><Text selectable numberOfLines={6} style={styles.output}>{prompt}</Text>
      <Pressable onPress={onShowTerminal} accessibilityRole="button" hitSlop={LINK_SLOP}><Text style={styles.link}>打开终端进行选择 →</Text></Pressable>
    </View> : null}
    <FlatList
      key={identity} ref={list} testID="terminal-clean-log" style={styles.list} contentContainerStyle={styles.content}
      data={rows} keyExtractor={(row) => row.key} inverted
      maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 60 }}
      initialNumToRender={16} maxToRenderPerBatch={12} windowSize={7}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      onScroll={(event) => { const next = event.nativeEvent.contentOffset.y > 250; if (next !== isAway) setAway({ identity, value: next }); }} scrollEventThrottle={100}
      onEndReached={() => { if (!state.historyError) void store.loadOlder(); }} onEndReachedThreshold={2}
      renderItem={({ item: row }) => row.kind === 'user' ? <UserLine text={row.text} />
        : row.kind === 'text' ? <AgentText text={row.text} />
        : <ToolRun row={row} open={opened.has(row.key)} openCalls={opened} onToggle={toggle} />}
      ListHeaderComponent={<View style={styles.latest}>
        {state.submissions.map((submission) => <View key={submission.id}>
          <UserLine text={submission.text} />
          <Text style={[styles.receipt, submission.status === 'not_sent' && styles.error]}>{submission.status === 'sending' ? '正在发送…' : submission.status === 'sent' ? '已发送到终端' : submission.status === 'unknown' ? '发送未确认，请先查看终端；草稿已保留' : submission.message ?? '未发送，草稿已保留'}</Text>
        </View>)}
        {state.available === false && !state.blocked ? <View style={styles.unavailable}>
          <Text style={styles.dim}>这个终端没有可读取的对话记录，纯净模式只用于 Claude 和 Codex。</Text>
          <Pressable onPress={onShowTerminal} accessibilityRole="button" hitSlop={LINK_SLOP}><Text style={styles.link}>回到终端 →</Text></Pressable>
        </View> : null}
        {state.active && connected && !decision && !prompt ? <View style={styles.activity} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={colors.yellow} style={styles.spinner} />
          <Text style={styles.activityText} numberOfLines={1}>{currentActivity(state.items)}</Text>
        </View> : null}
      </View>}
      ListFooterComponent={<View style={styles.boundary}>
        {(state.loading && !state.items.length) || state.loadingOlder ? <ActivityIndicator color={colors.green} /> : null}
        {state.historyError ? <Pressable onPress={() => void store.loadOlder()} disabled={!connected || state.loadingOlder} accessibilityRole="button" hitSlop={LINK_SLOP}>
          <Text style={styles.link}>{state.historyError} · 重试</Text></Pressable> : null}
        {state.items.length && !state.cursor && !state.loadingOlder ? <Text style={styles.dim}>── 对话开头 ──</Text> : null}
      </View>}
      ListEmptyComponent={state.available === true && !state.loading ? <Text style={styles.dim}>发送消息，继续当前终端里的对话。</Text> : undefined}
    />
    {isAway ? <Pressable onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })} style={styles.jump} accessibilityRole="button" hitSlop={LINK_SLOP}>
      <Text style={styles.link}>回到最新 ↓</Text></Pressable> : null}
  </View>;
}

const UserLine = memo(function UserLine({ text }: { text: string }) {
  return <View style={styles.user} accessibilityLabel={`你：${text}`}>
    <Text style={styles.userMark}>›</Text>
    <Text selectable style={styles.userText}>{text}</Text>
  </View>;
});

const AgentText = memo(function AgentText({ text }: { text: string }) {
  return <View style={styles.agent}>
    <Text style={styles.agentMark}>⏺</Text>
    <MarkdownLite text={text} />
  </View>;
});

function ToolRun({ row, open, openCalls, onToggle }: { row: Extract<CleanRow, { kind: 'tools' }>; open: boolean; openCalls: ReadonlySet<string>; onToggle(key: string): void }) {
  return <View style={styles.tools}>
    <Pressable onPress={() => onToggle(row.key)} accessibilityRole="button" accessibilityState={{ expanded: open }}
      accessibilityLabel={`${open ? '收起' : '展开'}工具调用：${row.summary}`} style={({ pressed }) => [styles.toolsLine, pressed && styles.pressed]}>
      <Text style={styles.toolsText} numberOfLines={1}>{open ? '▾' : '▸'} {row.summary}{row.running ? ' · 进行中' : ''}{row.failed ? ' · 有失败' : ''}</Text>
    </Pressable>
    {open ? row.tools.map((tool) => <ToolCall key={tool.item.id} tool={tool} open={openCalls.has(`call:${tool.item.id}`)} onToggle={() => onToggle(`call:${tool.item.id}`)} />) : null}
  </View>;
}

function ToolCall({ tool, open, onToggle }: { tool: CleanTool; open: boolean; onToggle(): void }) {
  const output = open ? toolOutput(tool.item).split('\n') : [];
  return <View style={styles.call}>
    <Pressable onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${open ? '收起' : '展开'}：${tool.summary}`}
      style={({ pressed }) => [styles.callLine, pressed && styles.pressed]}>
      <Text style={[styles.callText, tool.failed && styles.error, tool.running && styles.running]} numberOfLines={1}>{tool.summary}</Text>
    </Pressable>
    {open ? <Text selectable style={styles.output}>{output.slice(0, OUTPUT_LINES).join('\n')}{output.length > OUTPUT_LINES ? `\n… 还有 ${output.length - OUTPUT_LINES} 行` : ''}</Text> : null}
  </View>;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.terminal },
  list: { flex: 1 },
  content: { paddingHorizontal: 14, paddingVertical: 12, gap: 10 },
  latest: { gap: 10 },
  user: { flexDirection: 'row', gap: 8, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 6, backgroundColor: colors.surfaceSunken },
  userMark: { color: colors.green, fontFamily: fonts.mono, fontSize: 13, lineHeight: 20 },
  userText: { flex: 1, color: colors.ink, fontFamily: fonts.mono, fontSize: 13, lineHeight: 20 },
  agent: { flexDirection: 'row', gap: 8 },
  agentMark: { color: colors.inkDim, fontSize: 10, lineHeight: 20, width: 12 },
  tools: { paddingLeft: 20, gap: 2 },
  toolsLine: { alignSelf: 'flex-start', paddingVertical: 2 },
  toolsText: { color: colors.muted, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
  call: { paddingLeft: 14 },
  callLine: { paddingVertical: 1 },
  callText: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
  output: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 11, lineHeight: 16, backgroundColor: colors.surfaceSunken, padding: 8, borderRadius: 6, marginVertical: 2 },
  running: { color: colors.yellow },
  error: { color: colors.red, fontSize: 12 },
  pressed: { opacity: 0.6 },
  receipt: { color: colors.muted, fontSize: 11, alignSelf: 'flex-end', marginTop: 2 },
  activity: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 2 },
  spinner: { transform: [{ scale: 0.7 }] },
  activityText: { flex: 1, color: colors.yellow, fontFamily: fonts.mono, fontSize: 12 },
  unavailable: { gap: 6, padding: 12, borderRadius: 8, backgroundColor: colors.surfaceSunken },
  notice: { padding: 12, backgroundColor: colors.surface, gap: 4 },
  prompt: { padding: 12, backgroundColor: colors.surfaceRaised, gap: 6, maxHeight: 210 },
  promptTitle: { color: colors.yellow, fontSize: 13, fontWeight: '600' },
  dim: { color: colors.muted, fontSize: 12, textAlign: 'center', paddingVertical: 8 },
  link: { color: colors.green, fontSize: 13, paddingVertical: 4 },
  boundary: { gap: 8, alignItems: 'center', paddingVertical: 12 },
  jump: { position: 'absolute', bottom: 12, right: 12, backgroundColor: colors.surfaceRaised, borderRadius: 20, paddingHorizontal: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
});

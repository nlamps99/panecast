import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { cleanTimeline, currentActivity, toolOutput, type CleanRow, type CleanTool } from '../session/cleanTimeline';
import type { TerminalConversationStore } from '../session/terminalConversation';
import type { TerminalSession } from '../session/terminalSession';
import { terminalFooter, type TerminalFooter } from '../session/terminalFooter';
import { terminalDecision, terminalPrompt } from '../session/terminalPrompt';
import { useStore } from '../state/hooks';
import { plainTerminalRows } from '../terminal/textTools';
import { MarkdownLite } from './MarkdownLite';
import { ConversationImages, useTerminalImages } from './RemoteImage';
import type { AgentImage } from '../session/sourceStore';
import { PATH_TEXT_DATA } from '../input/terminalCopy';
import { TerminalDecisionCard } from './TerminalDecisionCard';
import { colors, fonts } from './theme';

/**
 * 纯净: the terminal's conversation as a clean log, for Claude (and Codex)
 * terminals. What the person said, what the agent wrote, and each run of
 * tool calls folded into one dim line that opens into one line per call,
 * each opening into its output. What Claude Code itself puts into the
 * conversation (task notifications, reminders, command echoes) is left out.
 * Questions and permission prompts show as in the chat view. Underneath,
 * the bottom of the terminal as a bar: the agent's working line or its
 * waiting prompt, or the shell prompt once no agent runs there.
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
  const footer = useMemo(() => terminalFooter(terminal.screen.rows), [terminal.screen.rows]);
  const lastSubmission = state.submissions.at(-1)?.id;
  useEffect(() => { if (lastSubmission) list.current?.scrollToOffset({ offset: 0, animated: true }); }, [lastSubmission]);
  const isAway = away.identity === identity && away.value;

  return <View style={styles.container} testID="terminal-clean">
    {state.error ? <View style={styles.notice}><Text style={styles.error}>{state.error}</Text>
      <Pressable onPress={() => void store.refresh()} accessibilityRole="button" hitSlop={LINK_SLOP}><Text style={styles.link}>重试读取</Text></Pressable></View> : null}
    <View style={styles.list}><FlatList
      key={identity} ref={list} testID="terminal-clean-log" style={styles.list} contentContainerStyle={styles.content}
      data={rows} keyExtractor={(row) => row.key} inverted
      maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 60 }}
      initialNumToRender={16} maxToRenderPerBatch={12} windowSize={7}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      onScroll={(event) => { const next = event.nativeEvent.contentOffset.y > 250; if (next !== isAway) setAway({ identity, value: next }); }} scrollEventThrottle={100}
      onEndReached={() => { if (!state.historyError) void store.loadOlder(); }} onEndReachedThreshold={2}
      renderItem={({ item: row }) => row.kind === 'user' ? <UserLine text={row.text} images={row.images} />
        : row.kind === 'text' ? <AgentText text={row.text} images={row.images} />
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
      </View>}
      ListFooterComponent={<View style={styles.boundary}>
        {(state.loading && !state.items.length) || state.loadingOlder ? <ActivityIndicator color={colors.green} /> : null}
        {state.historyError ? <Pressable onPress={() => void store.loadOlder()} disabled={!connected || state.loadingOlder} accessibilityRole="button" hitSlop={LINK_SLOP}>
          <Text style={styles.link}>{state.historyError} · 重试</Text></Pressable> : null}
        {state.items.length && !state.cursor && !state.loadingOlder ? <Text style={styles.dim}>已到对话开头</Text> : null}
      </View>}
      ListEmptyComponent={state.available === true && !state.loading ? <Text style={styles.dim}>发送消息，继续当前终端里的对话。</Text> : undefined}
    />
    {isAway ? <Pressable onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })} style={styles.jump} accessibilityRole="button" hitSlop={LINK_SLOP}>
      <Text style={styles.jumpText}>↓ 最新</Text></Pressable> : null}
    </View>
    {decision ? <TerminalDecisionCard key={decision.id} decision={decision} screen={terminal.screen} session={session}
      enabled={active && connected && !readOnly && !terminal.input.busy && !state.blocked} onShowTerminal={onShowTerminal} /> : prompt ? <View style={styles.prompt}>
      <Text style={styles.promptTitle}>终端等待选择</Text><Text selectable numberOfLines={6} style={styles.output}>{prompt}</Text>
      <Pressable onPress={onShowTerminal} accessibilityRole="button" hitSlop={LINK_SLOP}><Text style={styles.link}>打开终端进行选择 →</Text></Pressable>
    </View> : null}
    <CleanFooter footer={footer} connected={connected} reading={terminal.fromCache === true || terminal.subscription === 'subscribing'} choosing={Boolean(decision || prompt)}
      working={state.active ? currentActivity(state.items) : null} />
  </View>;
}

const SPINNERS = { claude: ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'], codex: ['•', '◦'] };

/** The agent's working mark, turning as in the terminal. */
function Spinner({ agent }: { agent: 'claude' | 'codex' }) {
  const frames = SPINNERS[agent];
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setFrame((current) => (current + 1) % frames.length), agent === 'codex' ? 500 : 120);
    return () => clearInterval(timer);
  }, [agent, frames.length]);
  return <Text style={[styles.footerMark, styles.working]}>{frames[frame % frames.length]}</Text>;
}

/**
 * The bar under the log, never empty: offline or reading, a question to
 * answer above, the agent working (its own line, else what the record says it
 * is doing) or waiting with whatever sits unsent in its prompt, the shell
 * prompt, or the terminal's last line.
 */
function CleanFooter({ footer, connected, reading, choosing, working }: {
  footer: TerminalFooter | null; connected: boolean; reading: boolean; choosing: boolean; working: string | null;
}) {
  const body = !connected ? <Text style={styles.footerDim}>○ 未连接到电脑</Text>
    : reading ? <Text style={styles.footerDim}>○ 正在读取终端…</Text>
    : choosing ? <View style={styles.footerRow}><Text style={[styles.footerMark, styles.working]}>?</Text><Text style={styles.footerWorking}>等你在上面选择</Text></View>
    : footer?.kind === 'agent' ? <>
      {footer.busy || working ? <View style={styles.footerRow}>
        <Spinner agent={footer.agent} />
        <Text style={styles.footerText} numberOfLines={2}>
          <Text style={styles.footerWorking}>{footer.status?.text ?? working ?? '正在处理…'}</Text>
          {footer.status?.detail ? <Text style={styles.footerDetail}>{`  ${footer.status.detail.replace(/\s*[·•]?\s*esc to interrupt/i, '')}`}</Text> : null}
        </Text>
      </View> : null}
      <View style={styles.footerRow}>
        <Text style={[styles.footerMark, styles.promptMark]}>{footer.agent === 'codex' ? '›' : '❯'}</Text>
        {footer.input ? <Text style={styles.footerInput} numberOfLines={3}>{footer.input}</Text>
          : <Text style={styles.footerDim}>{footer.busy || working ? '▍' : '等待输入'}</Text>}
      </View>
      {footer.hint ? <Text style={styles.footerHint} numberOfLines={1}>{footer.hint}</Text> : null}
    </>
    : <>
      {working ? <View style={styles.footerRow}><Spinner agent="claude" /><Text style={[styles.footerText, styles.footerWorking]} numberOfLines={1}>{working}</Text></View> : null}
      {footer?.kind === 'shell' ? <Text style={styles.footerInput} numberOfLines={2}>{footer.line}<Text style={styles.footerDim}> ▍</Text></Text>
        : footer ? <Text style={styles.footerDim} numberOfLines={1}>{footer.line}</Text>
        : !working ? <Text style={styles.footerDim}>○ 终端暂时没有内容</Text> : null}
    </>;
  return <View style={styles.footer} testID="terminal-clean-footer" accessibilityLiveRegion="polite">{body}</View>;
}

const UserLine = memo(function UserLine({ text, images }: { text: string; images?: readonly AgentImage[] }) {
  const imageCtx = useTerminalImages();
  const hidePlaceholder = Boolean(imageCtx && images?.length && text.trim() === '[图片]');
  return <View style={styles.userWrap} accessibilityLabel={`你：${text}`}>
    <View style={styles.userBubble}>
      {!hidePlaceholder && text ? <Text selectable style={styles.userText} {...PATH_TEXT_DATA}>{text}</Text> : null}
      <ConversationImages text={text} images={images} />
    </View>
  </View>;
});

const AgentText = memo(function AgentText({ text, images }: { text: string; images?: readonly AgentImage[] }) {
  return <View style={styles.agent}>
    <MarkdownLite text={text} variant="prose" />
    <ConversationImages text={text} images={images} />
  </View>;
});

function ToolRun({ row, open, openCalls, onToggle }: { row: Extract<CleanRow, { kind: 'tools' }>; open: boolean; openCalls: ReadonlySet<string>; onToggle(key: string): void }) {
  const imageCount = row.tools.reduce((n, t) => n + (t.item.images?.length ?? 0), 0);
  return <View style={styles.tools}>
    <Pressable onPress={() => onToggle(row.key)} accessibilityRole="button" accessibilityState={{ expanded: open }}
      accessibilityLabel={`${open ? '收起' : '展开'}工具调用：${row.summary}`} style={({ pressed }) => [styles.toolsLine, pressed && styles.pressed]}>
      <Text style={styles.toolsText} numberOfLines={1}>{open ? '▾' : '▸'} {row.summary}{imageCount > 0 ? ` · ${imageCount} 张图` : ''}{row.running ? ' · 进行中' : ''}{row.failed ? ' · 有失败' : ''}</Text>
    </Pressable>
    {open ? row.tools.map((tool) => <ToolCall key={tool.item.id} tool={tool} open={openCalls.has(`call:${tool.item.id}`)} onToggle={() => onToggle(`call:${tool.item.id}`)} />) : null}
  </View>;
}

function ToolCall({ tool, open, onToggle }: { tool: CleanTool; open: boolean; onToggle(): void }) {
  const rawOutput = open ? toolOutput(tool.item) : '';
  const output = open ? rawOutput.split('\n') : [];
  return <View style={styles.call}>
    <Pressable onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${open ? '收起' : '展开'}：${tool.summary}`}
      style={({ pressed }) => [styles.callLine, pressed && styles.pressed]}>
      <Text style={[styles.callText, tool.failed && styles.error, tool.running && styles.running]} numberOfLines={1}>{tool.summary}</Text>
    </Pressable>
    {open ? <>
      {!(tool.item.images?.length && rawOutput.trim() === '[图片]') ? <Text selectable style={styles.output} {...PATH_TEXT_DATA}>{output.slice(0, OUTPUT_LINES).join('\n')}{output.length > OUTPUT_LINES ? `\n… 还有 ${output.length - OUTPUT_LINES} 行` : ''}</Text> : null}
      <ConversationImages text={rawOutput} images={tool.item.images} />
    </> : null}
  </View>;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  list: { flex: 1 },
  content: { paddingHorizontal: 16, paddingVertical: 14, gap: 14 },
  latest: { gap: 12 },
  userWrap: { alignItems: 'flex-end', paddingLeft: 44 },
  userBubble: {
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: colors.surfaceRaised,
    gap: 6,
    maxWidth: '100%',
  },
  userText: { color: colors.ink, fontSize: 15, lineHeight: 22 },
  agent: { gap: 8, paddingRight: 8 },
  tools: { gap: 4 },
  toolsLine: {
    alignSelf: 'flex-start',
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 13,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  toolsText: { color: colors.inkDim, fontSize: 12.5, fontWeight: '500' },
  call: { paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: colors.divider, marginLeft: 8, gap: 3 },
  callLine: { paddingVertical: 2 },
  callText: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
  output: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 11.5, lineHeight: 17, backgroundColor: colors.surfaceSunken, padding: 10, borderRadius: 10, marginVertical: 2 },
  running: { color: colors.yellow },
  error: { color: colors.red, fontSize: 12 },
  pressed: { opacity: 0.65 },
  receipt: { color: colors.muted, fontSize: 11, alignSelf: 'flex-end', marginTop: 3 },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 7,
    paddingBottom: 8,
    gap: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.divider,
    backgroundColor: colors.canvas,
  },
  footerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  footerMark: { width: 12, fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  promptMark: { color: colors.green },
  working: { color: colors.yellow },
  footerText: { flex: 1, fontSize: 12.5, lineHeight: 19 },
  footerWorking: { color: colors.yellow, fontSize: 12.5, lineHeight: 19, fontWeight: '500' },
  footerDetail: { color: colors.muted, fontSize: 11.5 },
  footerInput: { flex: 1, color: colors.ink, fontFamily: fonts.mono, fontSize: 12, lineHeight: 19 },
  footerDim: { color: colors.muted, fontSize: 12, lineHeight: 19 },
  footerHint: { color: colors.muted, fontSize: 11, lineHeight: 16, paddingLeft: 20 },
  unavailable: { gap: 8, padding: 14, borderRadius: 16, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  notice: { marginHorizontal: 12, marginTop: 6, padding: 12, borderRadius: 14, backgroundColor: colors.surface, gap: 4 },
  prompt: { marginHorizontal: 12, marginBottom: 6, padding: 14, borderRadius: 18, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, gap: 8, maxHeight: 210 },
  promptTitle: { color: colors.yellow, fontSize: 13.5, fontWeight: '700' },
  dim: { color: colors.muted, fontSize: 12.5, textAlign: 'center', paddingVertical: 8 },
  link: { color: colors.ink, fontSize: 13, fontWeight: '600', paddingVertical: 4 },
  boundary: { gap: 8, alignItems: 'center', paddingVertical: 12 },
  jump: {
    position: 'absolute',
    bottom: 12,
    alignSelf: 'center',
    backgroundColor: colors.surfaceRaised,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  jumpText: { color: colors.ink, fontSize: 12.5, fontWeight: '600' },
});

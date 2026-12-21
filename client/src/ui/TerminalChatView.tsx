import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { agentTimeline, type AgentTimelineRow } from '../session/agentTimeline';
import type { TerminalConversationStore } from '../session/terminalConversation';
import type { TerminalSession } from '../session/terminalSession';
import { terminalDecision, terminalPrompt } from '../session/terminalPrompt';
import { useStore } from '../state/hooks';
import { plainTerminalRows } from '../terminal/textTools';
import { AgentMessage, AgentToolsSummary } from './AgentConversationItem';
import { GlassSurface } from './GlassSurface';
import { TerminalActivityBadge } from './TerminalActivityBadge';
import { TerminalDecisionCard } from './TerminalDecisionCard';
import { fitOutputRules, outputColumns } from './chatOutput';
import { colors, fonts } from './theme';

const EMPTY: ReadonlySet<string> = new Set();
const OUTPUT_FONT_SIZE = 12, OUTPUT_PADDING = 12;
const LINK_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };

/** `active`: the terminal tab is on screen. A hidden tab stays mounted; its question card must not take keys. */
export function TerminalChatView({
  store,
  session,
  connected,
  onShowTerminal,
  readOnly = false,
  active = true,
}: {
  store: TerminalConversationStore;
  session: TerminalSession;
  connected: boolean;
  onShowTerminal(): void;
  readOnly?: boolean;
  active?: boolean;
}) {
  const state = useStore(store);
  const terminal = useStore(session);
  const list = useRef<FlatList<AgentTimelineRow>>(null);
  const identity = `${state.target?.workspaceId}:${state.target?.surfaceId}:${state.conversationId}:${state.generation}`;
  const [expansion, setExpansion] = useState<{ identity: string; keys: ReadonlySet<string> }>({ identity, keys: EMPTY });
  const [position, setPosition] = useState({ identity, away: false });
  const [outputWidth, setOutputWidth] = useState(0);
  const expanded = expansion.identity === identity ? expansion.keys : EMPTY;
  const away = position.identity === identity && position.away;
  const rows = useMemo(() => agentTimeline([{ id: identity, status: 'completed', items: state.items }], expanded).reverse(), [state.items, identity, expanded]);
  // A cached screen can show a question that was answered meanwhile.
  const live = state.available && !terminal.fromCache;
  const prompt = live ? terminalPrompt(plainTerminalRows(terminal.screen.rows)) : null;
  const decision = live ? terminalDecision(plainTerminalRows(terminal.screen.rows)) : null;
  const lastSubmission = state.submissions.at(-1)?.id;
  useEffect(() => { if (lastSubmission) list.current?.scrollToOffset({ offset: 0, animated: true }); }, [lastSubmission]);

  return (
    <View style={styles.container} testID="terminal-chat">
      {state.error ? (
        <View style={styles.noticePill}>
          <Text style={styles.error} numberOfLines={2}>{state.error}</Text>
          <Pressable onPress={() => void store.refresh()} accessibilityRole="button" hitSlop={LINK_SLOP}>
            <Text style={styles.retryLink}>重试读取</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.stage}>
        <FlatList
          key={identity}
          ref={list}
          testID="terminal-chat-messages"
          style={styles.list}
          contentContainerStyle={styles.content}
          data={rows}
          keyExtractor={(row) => row.key}
          inverted
          maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 60 }}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onScroll={(event) => {
            const next = event.nativeEvent.contentOffset.y > 250;
            if (next !== away) setPosition({ identity, away: next });
          }}
          scrollEventThrottle={100}
          onEndReached={() => { if (!state.historyError) void store.loadOlder(); }}
          onEndReachedThreshold={2}
          renderItem={({ item: row }) =>
            row.kind === 'item' ? (
              <AgentMessage item={row.item} agentLabel={state.name} bubble />
            ) : row.kind === 'tools' ? (
              <AgentToolsSummary
                group={row}
                onToggle={() =>
                  setExpansion((current) => {
                    const next = new Set(current.identity === identity ? current.keys : EMPTY);
                    if (next.has(row.key)) next.delete(row.key);
                    else next.add(row.key);
                    return { identity, keys: next };
                  })
                }
              />
            ) : null
          }
          ListHeaderComponent={
            <View style={styles.latest}>
              {state.submissions.map((submission) => (
                <View key={submission.id} style={styles.submission}>
                  <AgentMessage item={{ id: submission.id, type: 'userMessage', content: [{ type: 'text', text: submission.text }] }} bubble />
                  {submission.status !== 'sent' ? (
                    <Text style={[styles.receipt, submission.status === 'not_sent' && styles.error]}>
                      {submission.status === 'sending'
                        ? '正在发送…'
                        : submission.status === 'unknown'
                        ? '发送未确认，请先查看终端；草稿已保留'
                        : submission.message ?? '未发送，草稿已保留'}
                    </Text>
                  ) : null}
                </View>
              ))}
              {state.available === false && !state.blocked ? (
                <View style={styles.output} onLayout={(event) => setOutputWidth(event.nativeEvent.layout.width - OUTPUT_PADDING * 2)}>
                  <View style={styles.outputHeader}>
                    <Text style={styles.meta}>当前终端实时输出</Text>
                    <Pressable onPress={onShowTerminal} hitSlop={LINK_SLOP} accessibilityRole="button">
                      <Text style={styles.retryLink}>切换到终端视图 →</Text>
                    </Pressable>
                  </View>
                  <Text selectable style={styles.code}>
                    {state.output ? fitOutputRules(state.output, outputWidth > 0 ? outputColumns(outputWidth, OUTPUT_FONT_SIZE) : 0) : '等待终端输出…'}
                  </Text>
                </View>
              ) : null}
              {state.active && connected && !decision && !prompt ? (
                <View style={styles.workingPill}>
                  <TerminalActivityBadge activity={{ status: 'running', at: 0 }} />
                  <Text style={styles.workingText}>{state.name || 'Agent'} 正在思考…</Text>
                </View>
              ) : null}
            </View>
          }
          ListFooterComponent={
            <View style={styles.boundary}>
              {(state.loading && !state.items.length) || state.loadingOlder ? <ActivityIndicator color={colors.inkDim} /> : null}
              {state.historyError ? (
                <>
                  <Text style={styles.error}>{state.historyError}</Text>
                  <Pressable onPress={() => void store.loadOlder()} disabled={!connected || state.loadingOlder} accessibilityRole="button" hitSlop={LINK_SLOP}>
                    <Text style={styles.retryLink}>重试读取历史</Text>
                  </Pressable>
                </>
              ) : null}
              {state.available === false && !state.error ? null : state.items.length && !state.cursor && !state.loadingOlder ? (
                <Text style={styles.boundaryMark}>已到对话开头</Text>
              ) : null}
              {state.fromCache && !connected ? <Text style={styles.boundaryMark}>离线缓存</Text> : null}
            </View>
          }
          ListEmptyComponent={
            state.available === true && !state.loading ? (
              <View style={styles.emptyWrap}>
                <Text style={styles.emptyTitle}>{state.name || 'Agent'} 已就绪</Text>
                <Text style={styles.empty}>在下方胶囊输入消息，开始或继续任务。</Text>
              </View>
            ) : undefined
          }
        />
        {away ? (
          <Pressable
            onPress={() => list.current?.scrollToOffset({ offset: 0, animated: true })}
            style={styles.jumpWrap}
            accessibilityRole="button"
            accessibilityLabel="回到最新消息"
            hitSlop={LINK_SLOP}
          >
            <GlassSurface style={styles.jumpGlass} fallbackStyle={styles.jumpFallback}>
              <Text style={styles.jumpText}>↓ 最新</Text>
            </GlassSurface>
          </Pressable>
        ) : null}
      </View>
      {decision ? (
        <TerminalDecisionCard
          key={decision.id}
          decision={decision}
          screen={terminal.screen}
          session={session}
          enabled={active && connected && !readOnly && !terminal.input.busy && !state.blocked}
          onShowTerminal={onShowTerminal}
        />
      ) : prompt ? (
        <View style={styles.prompt} accessibilityLiveRegion="polite">
          <View style={styles.promptHeader}>
            <Text style={styles.promptTitle}>终端等待选择</Text>
            <Pressable onPress={onShowTerminal} accessibilityRole="button" hitSlop={LINK_SLOP}>
              <Text style={styles.retryLink}>打开终端选择 →</Text>
            </Pressable>
          </View>
          <Text selectable numberOfLines={5} style={styles.code}>{prompt}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.terminal },
  stage: { flex: 1 },
  list: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 18, gap: 14 },
  latest: { gap: 12 },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  code: { color: colors.ink, fontFamily: fonts.mono, fontSize: OUTPUT_FONT_SIZE, lineHeight: 19 },
  retryLink: { color: colors.ink, fontSize: 12.5, fontWeight: '600' },
  error: { color: colors.red, fontSize: 12.5, lineHeight: 18, flexShrink: 1 },
  noticePill: {
    marginHorizontal: 14,
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  prompt: {
    marginHorizontal: 12,
    marginVertical: 6,
    padding: 13,
    borderRadius: 18,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    gap: 6,
    maxHeight: 200,
  },
  promptHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  promptTitle: { color: colors.yellow, fontSize: 12.5, fontWeight: '600' },
  submission: { gap: 3 },
  receipt: { color: colors.muted, fontSize: 11, alignSelf: 'flex-end', marginRight: 6 },
  output: {
    padding: OUTPUT_PADDING,
    backgroundColor: colors.surfaceSunken,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    gap: 8,
  },
  outputHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  workingPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
  },
  workingText: {
    color: colors.muted,
    fontSize: 12.5,
  },
  boundary: { gap: 8, alignItems: 'center', paddingVertical: 14 },
  boundaryMark: { color: colors.muted, fontSize: 11.5 },
  emptyWrap: { alignItems: 'center', paddingVertical: 36, paddingHorizontal: 24, gap: 6 },
  emptyTitle: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  empty: { color: colors.muted, fontSize: 13.5, textAlign: 'center', lineHeight: 20 },
  jumpWrap: { position: 'absolute', bottom: 12, alignSelf: 'center' },
  jumpGlass: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 7, overflow: 'hidden' },
  jumpFallback: {
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  jumpText: { color: colors.terminalText, fontSize: 12.5, fontWeight: '600' },
});

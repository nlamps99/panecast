import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';

import type { AgentToolGroup } from '../session/agentTimeline';
import { useAppearance } from '../state/appearance';
import { itemText, type AgentItem } from '../session/sourceStore';
import { PATH_TEXT_DATA } from '../input/terminalCopy';
import { isDiffBlock, MarkdownLite } from './MarkdownLite';
import { ConversationImages, useTerminalImages } from './RemoteImage';
import { colors, fonts } from './theme';

const RUNNING = new Set(['inProgress', 'in_progress', 'running']);
const FAILED = new Set(['failed', 'error']);

export const AgentToolsSummary = memo(function AgentToolsSummary({ group, onToggle }: { group: AgentToolGroup; onToggle(): void }) {
  const counts = new Map<string, number>();
  let failed = 0, running = 0;
  for (const item of group.items) {
    const label = item.type === 'commandExecution' ? '命令' : item.type === 'fileChange' ? '修改' : item.type === 'mcpToolCall' ? '外部工具' : '工具';
    counts.set(label, (counts.get(label) ?? 0) + 1);
    if (FAILED.has(item.status ?? '')) failed++;
    if (RUNNING.has(item.status ?? '')) running++;
  }
  const summaryParts = [...counts].map(([label, count]) => `${label} ${count}`).join(' · ');
  const title = `${group.expanded ? '收起' : '已执行'} ${group.items.length} 步`;
  const status = failed > 0 ? `${failed} 项失败` : running > 0 ? '执行中' : '';
  return (
    <Pressable
      testID={`codex-tools-${group.key}`}
      onPress={onToggle}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      accessibilityRole="button"
      accessibilityLabel={`${group.expanded ? '收起' : '展开'}工具调用 · ${group.items.length} 项${status ? `，${status}` : ''}`}
      accessibilityState={{ expanded: group.expanded }}
      style={({ pressed }) => [styles.toolPill, group.expanded && styles.toolPillExpanded, pressed && styles.pressed]}
    >
      <View style={[styles.toolDot, failed > 0 ? styles.dotFailed : running > 0 ? styles.dotRunning : styles.dotDone]} />
      <Text style={styles.toolChevron}>{group.expanded ? '▾' : '▸'}</Text>
      <Text style={styles.toolPillTitle} numberOfLines={1}>
        {title}
        {summaryParts ? <Text style={styles.toolPillMeta}>{` · ${summaryParts}`}</Text> : null}
      </Text>
      {status ? <Text style={[styles.toolStatus, failed > 0 ? styles.failed : styles.running]}>{status}</Text> : null}
    </Pressable>
  );
});

export const AgentMessage = memo(function AgentMessage({
  item,
  agentLabel = 'Codex',
  bubble: _bubble = false,
}: {
  item: AgentItem;
  agentLabel?: string;
  bubble?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { chatScale } = useAppearance();
  const imageCtx = useTerminalImages();
  const content = itemText(item);
  const hasImages = Boolean(item.images?.length);
  if (!content && !hasImages) return null;

  const isUser = item.type === 'userMessage';
  const isTool = ['commandExecution', 'fileChange', 'toolExecution', 'mcpToolCall'].includes(item.type);
  const isFailed = FAILED.has(item.status ?? '');
  const isRunning = RUNNING.has(item.status ?? '');
  const hidePlaceholderText = Boolean(imageCtx && hasImages && content.trim() === '[图片]');

  if (isUser) {
    const userLines = content.split('\n');
    const foldableUser = content.length > 680 || userLines.length > 16;
    const previewText = !foldableUser || expanded
      ? content
      : userLines.length > 16
      ? `${userLines.slice(0, 12).join('\n')}…`
      : `${content.slice(0, 640)}…`;
    return (
      <View style={styles.userRow}>
        <View style={styles.userBubble}>
          {!hidePlaceholderText && content ? (
            <Text
              testID={`codex-item-${item.id}`}
              selectable
              style={[styles.userText, scaled(chatScale, false)]}
              {...PATH_TEXT_DATA}
            >
              {previewText}
            </Text>
          ) : null}
          <View testID={hidePlaceholderText ? `codex-item-${item.id}` : undefined}>
            <ConversationImages text={content} images={item.images} />
          </View>
          {foldableUser ? (
            <Pressable onPress={() => setExpanded(!expanded)} style={styles.inlineToggle} accessibilityRole="button" accessibilityState={{ expanded }}>
              <Text style={styles.toggle}>{expanded ? '收起 ▴' : '展开全文 ▾'}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }

  if (isTool) {
    const limit = 900;
    const kindLabel = item.type === 'fileChange'
      ? '修改'
      : item.type === 'commandExecution'
      ? '终端'
      : item.type === 'mcpToolCall'
      ? 'MCP'
      : item.tool || '工具';
    const headline = (item.command || content.split('\n')[0] || kindLabel).trim();
    const rest = item.command && content && content.trim() !== item.command.trim() ? content.trim() : (!item.command && content.includes('\n') ? content : '');
    const shownRest = expanded ? rest : rest.slice(0, limit);
    const diffOutput = Boolean(shownRest && isDiffBlock(shownRest, item.type === 'fileChange' ? 'diff' : undefined));
    return (
      <View style={styles.toolItemRow}>
        <View style={styles.toolCard}>
          <View style={styles.toolHeaderRow}>
            <Text style={styles.toolKindBadge}>{kindLabel}</Text>
            <Text
              testID={!rest ? `codex-item-${item.id}` : undefined}
              selectable
              numberOfLines={expanded ? undefined : 2}
              style={[styles.toolCommandText, scaled(chatScale, true)]}
              {...PATH_TEXT_DATA}
            >
              {headline}
            </Text>
            {isFailed ? <Text style={[styles.toolStatus, styles.failed]}>失败</Text> : isRunning ? <Text style={[styles.toolStatus, styles.running]}>进行中</Text> : null}
          </View>
          {!hidePlaceholderText && shownRest ? (
            diffOutput ? (
              <View testID={`codex-item-${item.id}`} style={styles.toolDiffBox}>
                {shownRest.split('\n').map((line, idx) => {
                  const add = line.startsWith('+') && !line.startsWith('+++');
                  const del = line.startsWith('-') && !line.startsWith('---');
                  const hunk = line.startsWith('@@');
                  return (
                    <View key={idx} style={[styles.toolDiffLine, add && styles.toolDiffAdd, del && styles.toolDiffDel, hunk && styles.toolDiffHunk]}>
                      <Text
                        selectable
                        style={[
                          styles.toolDiffText,
                          scaled(chatScale, true),
                          add && { color: colors.green },
                          del && { color: colors.red },
                          hunk && { color: colors.cyan },
                        ]}
                        {...PATH_TEXT_DATA}
                      >
                        {line || ' '}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text
                testID={`codex-item-${item.id}`}
                selectable
                style={[styles.toolOutputText, scaled(chatScale, true)]}
                {...PATH_TEXT_DATA}
              >
                {shownRest}
              </Text>
            )
          ) : null}
          <View testID={hidePlaceholderText ? `codex-item-${item.id}` : undefined}>
            <ConversationImages text={content} images={item.images} />
          </View>
          {rest.length > limit ? (
            <Pressable onPress={() => setExpanded(!expanded)} style={styles.inlineToggle} accessibilityRole="button" accessibilityState={{ expanded }}>
              <Text style={styles.toggle}>{expanded ? '收起输出 ▴' : '展开全部输出 ▾'}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }

  // Agent prose / plan: clean borderless editorial layout with full Markdown typography.
  const limit = 4800;
  const shown = expanded ? content : content.slice(0, limit);
  const showHeader = item.type === 'plan' || isFailed || isRunning;
  return (
    <View style={styles.agentBlock}>
      {showHeader ? (
        <View style={styles.agentMetaRow}>
          <Text style={styles.meta}>{item.type === 'plan' ? `${agentLabel} · 计划` : agentLabel}</Text>
          {isFailed ? <Text style={[styles.meta, styles.failed]}>失败</Text> : isRunning ? <Text style={[styles.meta, styles.running]}>进行中</Text> : null}
        </View>
      ) : null}
      {!hidePlaceholderText && shown ? (
        <MarkdownLite testID={`codex-item-${item.id}`} text={shown} variant="prose" scale={chatScale} />
      ) : null}
      <View testID={hidePlaceholderText ? `codex-item-${item.id}` : undefined}>
        <ConversationImages text={content} images={item.images} />
      </View>
      {content.length > limit ? (
        <Pressable onPress={() => setExpanded(!expanded)} style={styles.contentToggle} accessibilityRole="button" accessibilityState={{ expanded }}>
          <Text style={styles.toggle}>{expanded ? '收起内容' : '展开全文'}</Text>
        </Pressable>
      ) : null}
      {item.truncated ? <Text style={styles.meta}>内容过长，已保留片段；完整记录可在电脑查看。</Text> : null}
    </View>
  );
});

/** 对话文字大小 (appearance settings): the message text, scaled from its normal size. */
const scaledStyles = new Map<string, TextStyle>();
function scaled(scale: number, code: boolean): TextStyle | null {
  if (scale === 1) return null;
  const key = `${scale}:${code}`;
  let style = scaledStyles.get(key);
  if (!style) {
    const [size, line] = code ? [12, 18] : [15, 22];
    style = { fontSize: Math.round(size * scale), lineHeight: Math.round(line * scale) };
    scaledStyles.set(key, style);
  }
  return style;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  userRow: {
    alignItems: 'flex-end',
    paddingVertical: 2,
  },
  userBubble: {
    maxWidth: '84%',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 20,
    borderBottomRightRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.09)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.11)',
    gap: 6,
  },
  userText: {
    color: colors.terminalText,
    fontSize: 15,
    lineHeight: 22,
  },
  agentBlock: {
    paddingVertical: 4,
    paddingHorizontal: 2,
    gap: 6,
  },
  agentMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  toolPill: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderRadius: 16,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  toolPillExpanded: {
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
  },
  toolDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  dotDone: { backgroundColor: colors.muted },
  dotRunning: { backgroundColor: colors.yellow },
  dotFailed: { backgroundColor: colors.red },
  toolChevron: {
    color: colors.muted,
    fontSize: 11,
  },
  toolPillTitle: {
    flexShrink: 1,
    color: colors.inkDim,
    fontSize: 12.5,
    fontWeight: '500',
  },
  toolPillMeta: {
    color: colors.muted,
    fontWeight: '400',
  },
  toolStatus: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  toolItemRow: {
    paddingLeft: 10,
    borderLeftWidth: 1.5,
    borderLeftColor: colors.divider,
    marginLeft: 6,
  },
  toolCard: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: colors.surfaceSunken,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    gap: 6,
  },
  toolHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  toolKindBadge: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: '600',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    overflow: 'hidden',
  },
  toolCommandText: {
    flex: 1,
    color: colors.ink,
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 18,
  },
  toolOutputText: {
    color: colors.inkDim,
    fontFamily: fonts.mono,
    fontSize: 11.5,
    lineHeight: 17,
  },
  toolDiffBox: {
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: 'rgba(0, 0, 0, 0.22)',
    paddingVertical: 4,
  },
  toolDiffLine: {
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  toolDiffAdd: {
    backgroundColor: 'rgba(52, 211, 153, 0.13)',
  },
  toolDiffDel: {
    backgroundColor: 'rgba(248, 113, 113, 0.13)',
  },
  toolDiffHunk: {
    backgroundColor: 'rgba(56, 189, 248, 0.09)',
  },
  toolDiffText: {
    color: colors.inkDim,
    fontFamily: fonts.mono,
    fontSize: 11.5,
    lineHeight: 17,
  },
  meta: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  toggle: { color: colors.inkDim, fontSize: 12, fontWeight: '500' },
  failed: { color: colors.red },
  running: { color: colors.yellow },
  inlineToggle: { alignSelf: 'flex-start', paddingVertical: 4 },
  contentToggle: {
    alignSelf: 'flex-start',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
  },
});

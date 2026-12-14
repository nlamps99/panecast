import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';

import type { AgentToolGroup } from '../session/agentTimeline';
import { useAppearance } from '../state/appearance';
import { itemText, type AgentItem } from '../session/sourceStore';
import { colors, fonts } from './theme';
import { PATH_TEXT_DATA } from '../input/terminalCopy';
import { ConversationImages, useTerminalImages } from './RemoteImage';

const RUNNING = new Set(['inProgress', 'in_progress', 'running']);
const FAILED = new Set(['failed', 'error']);

export const AgentToolsSummary = memo(function AgentToolsSummary({ group, onToggle }: { group: AgentToolGroup; onToggle(): void }) {
  const counts = new Map<string, number>();
  let failed = 0, running = 0;
  for (const item of group.items) {
    const label = item.type === 'commandExecution' ? '命令' : item.type === 'fileChange' ? '文件修改' : item.type === 'mcpToolCall' ? '外部工具' : '工具';
    counts.set(label, (counts.get(label) ?? 0) + 1);
    if (FAILED.has(item.status ?? '')) failed++;
    if (RUNNING.has(item.status ?? '')) running++;
  }
  const title = `工具调用 · ${group.items.length} 项`;
  const status = [running > 0 ? `${running} 项进行中` : '', failed > 0 ? `${failed} 项失败` : ''].filter(Boolean).join(' · ');
  return <Pressable
    testID={`codex-tools-${group.key}`} onPress={onToggle}
    accessibilityRole="button" accessibilityLabel={`${group.expanded ? '收起' : '展开'}${title}${status ? `，${status}` : ''}`}
    accessibilityState={{ expanded: group.expanded }}
    style={({ pressed }) => [styles.tools, pressed && styles.pressed]}
  >
    <View style={styles.summaryRow}>
      <Text style={styles.summaryTitle}>{title}</Text>
      <Text style={styles.toggle}>{group.expanded ? '收起 ▴' : '展开 ▾'}</Text>
    </View>
    <View style={styles.summaryDetails}>
      <Text style={styles.meta}>{[...counts].map(([label, count]) => `${label} ${count}`).join(' · ')}</Text>
      {status ? <Text style={[styles.meta, failed > 0 ? styles.failed : styles.running]}>{status}</Text> : null}
    </View>
  </Pressable>;
});

export const AgentMessage = memo(function AgentMessage({ item, agentLabel = 'Codex', bubble = false }: { item: AgentItem; agentLabel?: string; bubble?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { chatScale } = useAppearance();
  const imageCtx = useTerminalImages();
  const content = itemText(item);
  const hasImages = Boolean(item.images?.length);
  if (!content && !hasImages) return null;
  const code = ['commandExecution', 'fileChange', 'toolExecution'].includes(item.type);
  const limit = code ? 1200 : 4000;
  const label = item.type === 'userMessage' ? '你' : item.type === 'agentMessage' ? agentLabel : item.type === 'fileChange' ? '文件修改' : item.type === 'commandExecution' ? '命令' : item.type === 'toolExecution' ? item.tool || '工具' : item.type === 'mcpToolCall' ? '外部工具' : '计划';
  const hidePlaceholderText = Boolean(imageCtx && hasImages && content.trim() === '[图片]');
  return <View style={[styles.message, item.type === 'userMessage' && styles.userMessage, bubble && styles.bubble, bubble && item.type === 'userMessage' && styles.userBubble]}>
    <View style={styles.summaryRow}>
      <Text style={styles.meta}>{label}</Text>
      {FAILED.has(item.status ?? '') ? <Text style={[styles.meta, styles.failed]}>失败</Text> : RUNNING.has(item.status ?? '') ? <Text style={[styles.meta, styles.running]}>进行中</Text> : null}
    </View>
    {!hidePlaceholderText && content ? <Text testID={`codex-item-${item.id}`} selectable style={[styles.messageText, code && styles.code, scaled(chatScale, code)]} {...PATH_TEXT_DATA}>{expanded ? content : content.slice(0, limit)}</Text> : null}
    <View testID={hidePlaceholderText ? `codex-item-${item.id}` : undefined}><ConversationImages text={content} images={item.images} /></View>
    {content.length > limit ? <Pressable onPress={() => setExpanded(!expanded)} style={styles.contentToggle} accessibilityRole="button" accessibilityState={{ expanded }}><Text style={styles.toggle}>{expanded ? '收起内容' : '展开内容'}</Text></Pressable> : null}
    {item.truncated ? <Text style={styles.meta}>内容过长，已保留片段；完整记录可在电脑查看。</Text> : null}
  </View>;
});

/** 对话文字大小 (appearance settings): the message text, scaled from its normal size. */
const scaledStyles = new Map<string, TextStyle>();
function scaled(scale: number, code: boolean): TextStyle | null {
  if (scale === 1) return null;
  const key = `${scale}:${code}`;
  let style = scaledStyles.get(key);
  if (!style) {
    const [size, line] = code ? [12, 19] : [14, 22];
    style = { fontSize: Math.round(size * scale), lineHeight: Math.round(line * scale) };
    scaledStyles.set(key, style);
  }
  return style;
}

const styles = StyleSheet.create({
  tools: { paddingVertical: 12, paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, gap: 6 },
  pressed: { opacity: 0.7 },
  summaryRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  summaryTitle: { flex: 1, color: colors.inkDim, fontSize: 13, fontWeight: '500' },
  summaryDetails: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  meta: { color: colors.inkDim, fontSize: 12, lineHeight: 18 },
  toggle: { color: colors.green, fontSize: 12 },
  failed: { color: colors.red }, running: { color: colors.yellow },
  message: { padding: 12, backgroundColor: colors.surface, borderRadius: 12, gap: 8 }, userMessage: { backgroundColor: colors.surfaceRaised },
  bubble: { alignSelf: 'flex-start', maxWidth: '94%' }, userBubble: { alignSelf: 'flex-end', borderTopRightRadius: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  messageText: { color: colors.ink, fontSize: 14, lineHeight: 22 }, code: { color: colors.ink, fontFamily: fonts.mono, fontSize: 12, lineHeight: 19 },
  contentToggle: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8, backgroundColor: colors.surfaceRaised },
});

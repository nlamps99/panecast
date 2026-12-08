import { memo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors, fonts } from './theme';
import { PATH_TEXT_DATA } from '../input/terminalCopy';

/**
 * The few Markdown forms an agent's replies use, drawn without the marks:
 * headings, lists, quotes, fenced code, **bold** and `code`. Everything
 * else (tables, links) stays as written. Nothing is fetched or run.
 */
type Block =
  | { kind: 'code'; text: string }
  | { kind: 'heading'; text: string; level: number }
  | { kind: 'item'; text: string; marker: string; indent: number }
  | { kind: 'quote'; text: string }
  | { kind: 'line'; text: string };

export function markdownBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) body.push(lines[i]);
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) { blocks.push({ kind: 'heading', text: heading[2], level: heading[1].length }); continue; }
    const item = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(line);
    if (item) { blocks.push({ kind: 'item', text: item[3], marker: /\d/.test(item[2]) ? item[2] : '•', indent: Math.min(3, Math.floor(item[1].length / 2)) }); continue; }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) { blocks.push({ kind: 'quote', text: quote[1] }); continue; }
    blocks.push({ kind: 'line', text: line });
  }
  return blocks;
}

/** **bold** and `code` inside a line. */
export function inlineRuns(text: string): { text: string; bold?: boolean; code?: boolean }[] {
  const runs: { text: string; bold?: boolean; code?: boolean }[] = [];
  const pattern = /(\*\*([^*\n]+)\*\*|`([^`\n]+)`)/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index) });
    runs.push(match[2] !== undefined ? { text: match[2], bold: true } : { text: match[3], code: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}

function Inline({ text, style }: { text: string; style?: object }): ReactNode {
  return <Text selectable style={[styles.text, style]} {...PATH_TEXT_DATA}>
    {inlineRuns(text).map((run, index) => <Text key={index} style={run.bold ? styles.bold : run.code ? styles.inlineCode : undefined}>{run.text}</Text>)}
  </Text>;
}

export const MarkdownLite = memo(function MarkdownLite({ text }: { text: string }) {
  const blocks = markdownBlocks(text);
  return <View style={styles.box}>
    {blocks.map((block, index) => {
      if (block.kind === 'code') return <Text key={index} selectable style={styles.code} {...PATH_TEXT_DATA}>{block.text}</Text>;
      if (block.kind === 'heading') return <Inline key={index} text={block.text} style={[styles.bold, block.level <= 2 && styles.heading]} />;
      if (block.kind === 'quote') return <Inline key={index} text={block.text} style={styles.quote} />;
      if (block.kind === 'item') return <View key={index} style={[styles.item, { paddingLeft: block.indent * 14 }]}>
        <Text style={styles.marker}>{block.marker}</Text><View style={styles.itemText}><Inline text={block.text} /></View>
      </View>;
      return block.text.trim() ? <Inline key={index} text={block.text} /> : <View key={index} style={styles.gap} />;
    })}
  </View>;
});

const styles = StyleSheet.create({
  box: { gap: 2, flexShrink: 1 },
  text: { color: colors.ink, fontFamily: fonts.mono, fontSize: 13, lineHeight: 20 },
  bold: { fontWeight: '700', color: colors.terminalText },
  heading: { color: colors.terminalText },
  inlineCode: { color: colors.cyan },
  quote: { color: colors.inkDim, borderLeftWidth: 2, borderLeftColor: colors.divider, paddingLeft: 8 },
  code: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18, backgroundColor: colors.surfaceSunken, padding: 8, borderRadius: 6, marginVertical: 2 },
  item: { flexDirection: 'row', gap: 6 },
  marker: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 13, lineHeight: 20, minWidth: 12 },
  itemText: { flex: 1 },
  gap: { height: 6 },
});

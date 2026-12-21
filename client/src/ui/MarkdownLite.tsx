import { memo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';

import { PATH_TEXT_DATA } from '../input/terminalCopy';
import { colors, fonts } from './theme';

/**
 * The few Markdown forms an agent's replies use, drawn without the marks:
 * headings, lists, quotes, fenced code, **bold** and `code`. Everything
 * else (tables, links) stays as written. Nothing is fetched or run.
 */
type Block =
  | { kind: 'code'; text: string; lang?: string }
  | { kind: 'heading'; text: string; level: number }
  | { kind: 'item'; text: string; marker: string; indent: number }
  | { kind: 'quote'; text: string }
  | { kind: 'line'; text: string };

function parseMarkdownBlocks(source: string, includeLang: boolean): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)\s*([a-zA-Z0-9_+-]{1,24})?\s*$/.exec(line);
    if (fence) {
      const lang = fence[2]?.toLowerCase();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) body.push(lines[i]);
      blocks.push(includeLang && lang ? { kind: 'code', text: body.join('\n'), lang } : { kind: 'code', text: body.join('\n') });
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

export function markdownBlocks(source: string): Block[] {
  return parseMarkdownBlocks(source, false);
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

function Inline({
  text,
  baseStyle,
  codeStyle,
  extraStyle,
}: {
  text: string;
  baseStyle: TextStyle;
  codeStyle: TextStyle;
  extraStyle?: TextStyle | (TextStyle | false | undefined)[];
}): ReactNode {
  return (
    <Text selectable style={[baseStyle, extraStyle]} {...PATH_TEXT_DATA}>
      {inlineRuns(text).map((run, index) => (
        <Text key={index} style={run.bold ? styles.bold : run.code ? codeStyle : undefined}>
          {run.text}
        </Text>
      ))}
    </Text>
  );
}

function CodeBlock({ text, lang, prose, scale }: { text: string; lang?: string; prose: boolean; scale: number }) {
  const [copied, setCopied] = useState(false);
  const codeSize = Math.round((prose ? 12.5 : 12) * scale);
  const codeLine = Math.round((prose ? 19 : 18) * scale);
  if (!prose) {
    return <Text selectable style={[styles.code, { fontSize: codeSize, lineHeight: codeLine }]} {...PATH_TEXT_DATA}>{text}</Text>;
  }
  const copy = () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Clipboard = require('../platform/clipboard') as typeof import('../platform/clipboard');
      void Clipboard.setStringAsync(text).then((ok) => {
        if (!ok) return;
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }).catch(() => {});
    } catch {}
  };
  return (
    <View style={styles.proseCodeCard}>
      <View style={styles.proseCodeHeader}>
        <Text style={styles.proseCodeLang}>{lang || 'code'}</Text>
        <Pressable onPress={copy} hitSlop={8} accessibilityRole="button" accessibilityLabel="复制代码">
          <Text style={styles.proseCodeCopy}>{copied ? '已复制' : '复制'}</Text>
        </Pressable>
      </View>
      <Text selectable style={[styles.proseCodeBody, { fontSize: codeSize, lineHeight: codeLine }]} {...PATH_TEXT_DATA}>
        {text}
      </Text>
    </View>
  );
}

export const MarkdownLite = memo(function MarkdownLite({
  text,
  variant = 'mono',
  scale = 1,
  testID,
}: {
  text: string;
  variant?: 'mono' | 'prose';
  scale?: number;
  testID?: string;
}) {
  const prose = variant === 'prose';
  const blocks = parseMarkdownBlocks(text, prose);
  const fontSize = Math.round((prose ? 15 : 13) * scale);
  const lineHeight = Math.round((prose ? 23 : 20) * scale);
  const baseStyle: TextStyle = prose
    ? { color: colors.ink, fontSize, lineHeight }
    : { color: colors.ink, fontFamily: fonts.mono, fontSize, lineHeight };
  const inlineCodeStyle = prose ? styles.proseInlineCode : styles.inlineCode;

  return (
    <View testID={testID} style={prose ? styles.proseBox : styles.box}>
      {blocks.map((block, index) => {
        if (block.kind === 'code') {
          return <CodeBlock key={index} text={block.text} lang={block.lang} prose={prose} scale={scale} />;
        }
        if (block.kind === 'heading') {
          const hSize = prose ? Math.round((block.level <= 2 ? 17 : 15.5) * scale) : fontSize;
          const hLine = prose ? Math.round((block.level <= 2 ? 24 : 22) * scale) : lineHeight;
          return (
            <Inline
              key={index}
              text={block.text}
              baseStyle={baseStyle}
              codeStyle={inlineCodeStyle}
              extraStyle={[styles.bold, block.level <= 2 && styles.heading, prose && { fontSize: hSize, lineHeight: hLine, marginTop: index > 0 ? 6 : 0 }]}
            />
          );
        }
        if (block.kind === 'quote') {
          return <Inline key={index} text={block.text} baseStyle={baseStyle} codeStyle={inlineCodeStyle} extraStyle={styles.quote} />;
        }
        if (block.kind === 'item') {
          return (
            <View key={index} style={[styles.item, { paddingLeft: block.indent * 14 }]}>
              <Text style={[prose ? styles.proseMarker : styles.marker, { fontSize, lineHeight }]}>{block.marker}</Text>
              <View style={styles.itemText}>
                <Inline text={block.text} baseStyle={baseStyle} codeStyle={inlineCodeStyle} />
              </View>
            </View>
          );
        }
        return block.text.trim()
          ? <Inline key={index} text={block.text} baseStyle={baseStyle} codeStyle={inlineCodeStyle} />
          : <View key={index} style={prose ? styles.proseGap : styles.gap} />;
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  box: { gap: 2, flexShrink: 1 },
  proseBox: { gap: 4, flexShrink: 1 },
  bold: { fontWeight: '700', color: colors.terminalText },
  heading: { color: colors.terminalText },
  inlineCode: { color: colors.cyan },
  proseInlineCode: {
    fontFamily: fonts.mono,
    fontSize: 13.5,
    color: colors.terminalText,
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
  },
  quote: { color: colors.inkDim, borderLeftWidth: 2, borderLeftColor: colors.divider, paddingLeft: 10 },
  code: {
    color: colors.inkDim,
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    backgroundColor: colors.surfaceSunken,
    padding: 8,
    borderRadius: 6,
    marginVertical: 2,
  },
  proseCodeCard: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.surfaceSunken,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    marginVertical: 4,
  },
  proseCodeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.divider,
  },
  proseCodeLang: {
    color: colors.muted,
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  proseCodeCopy: {
    color: colors.inkDim,
    fontSize: 11,
    fontWeight: '500',
  },
  proseCodeBody: {
    color: colors.ink,
    fontFamily: fonts.mono,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  item: { flexDirection: 'row', gap: 7 },
  marker: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 13, lineHeight: 20, minWidth: 12 },
  proseMarker: { color: colors.muted, minWidth: 14 },
  itemText: { flex: 1 },
  gap: { height: 6 },
  proseGap: { height: 8 },
});

import { memo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';

import { PATH_TEXT_DATA } from '../input/terminalCopy';
import { colors, fonts } from './theme';

/**
 * The few Markdown forms an agent's replies use, drawn without the marks:
 * headings, lists, quotes, fenced code, **bold** and `code`. Everything
 * else (tables, links) stays as written in mono mode; prose mode upgrades
 * tables, clickable links, syntax-colored code cards, diff blocks, and long
 * code folding. Nothing is fetched or run automatically.
 */
type Block =
  | { kind: 'code'; text: string; lang?: string }
  | { kind: 'heading'; text: string; level: number }
  | { kind: 'item'; text: string; marker: string; indent: number }
  | { kind: 'quote'; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'line'; text: string };

const CODE_FOLD_THRESHOLD = 26;
const CODE_FOLD_PREVIEW = 18;

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = inner.split('|').map((c) => c.trim());
  return cells.length >= 2 ? cells : null;
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return Boolean(cells && cells.every((cell) => /^:?-{2,}:?$/.test(cell)));
}

function parseMarkdownBlocks(source: string, proseMode: boolean): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*(```|~~~)\s*([a-zA-Z0-9_+-]{1,24})?\s*$/.exec(line);
    if (fence) {
      const lang = fence[2]?.toLowerCase();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) body.push(lines[i]);
      blocks.push(proseMode && lang ? { kind: 'code', text: body.join('\n'), lang } : { kind: 'code', text: body.join('\n') });
      continue;
    }
    if (proseMode && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      if (headers) {
        const rows: string[][] = [];
        i += 2;
        for (; i < lines.length; i++) {
          const row = splitTableRow(lines[i]);
          if (!row) {
            i--;
            break;
          }
          rows.push(row);
        }
        blocks.push({ kind: 'table', headers, rows });
        continue;
      }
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

type ProseRun = { text: string; bold?: boolean; code?: boolean; url?: string };

function proseInlineRuns(text: string): ProseRun[] {
  const runs: ProseRun[] = [];
  const pattern = /(\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"'`)\]]+))/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) runs.push({ text: text.slice(last, match.index) });
    if (match[2] !== undefined) runs.push({ text: match[2], bold: true });
    else if (match[3] !== undefined) runs.push({ text: match[3], code: true });
    else if (match[4] !== undefined && match[5] !== undefined) runs.push({ text: match[4], url: match[5] });
    else if (match[6] !== undefined) runs.push({ text: match[6], url: match[6] });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}

function openExternalUrl(url: string) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Linking = require('expo-linking') as typeof import('expo-linking');
    void Linking.openURL(url).catch(() => {});
  } catch {}
}

function Inline({
  text,
  baseStyle,
  codeStyle,
  prose = false,
  extraStyle,
}: {
  text: string;
  baseStyle: TextStyle;
  codeStyle: TextStyle;
  prose?: boolean;
  extraStyle?: TextStyle | (TextStyle | false | undefined)[];
}): ReactNode {
  const runs: ProseRun[] = prose ? proseInlineRuns(text) : inlineRuns(text);
  return (
    <Text selectable style={[baseStyle, extraStyle]} {...PATH_TEXT_DATA}>
      {runs.map((run, index) => (
        <Text
          key={index}
          onPress={run.url ? () => openExternalUrl(run.url!) : undefined}
          style={run.bold ? styles.bold : run.code ? codeStyle : run.url ? styles.linkRun : undefined}
        >
          {run.text}
        </Text>
      ))}
    </Text>
  );
}

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'async', 'await', 'import', 'from', 'export', 'default',
  'type', 'interface', 'class', 'extends', 'implements', 'new', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'typeof', 'in', 'of',
  'true', 'false', 'null', 'undefined', 'void', 'def', 'elif', 'except', 'lambda', 'with', 'as', 'pass',
  'yield', 'struct', 'enum', 'func', 'protocol', 'guard', 'var', 'fn', 'pub', 'impl', 'match', 'mut', 'use',
  'package', 'go', 'defer', 'select', 'chan',
]);

type CodeToken = { text: string; color?: string };

const TOKEN_PATTERN = /(\/\/.*$|#(?!!|include|define|pragma|[0-9a-fA-F]{3,8}\b).*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

function tokenizeCodeLine(line: string): CodeToken[] {
  if (line.length > 320) return [{ text: line }];
  const tokens: CodeToken[] = [];
  let last = 0;
  TOKEN_PATTERN.lastIndex = 0;
  for (let match = TOKEN_PATTERN.exec(line); match; match = TOKEN_PATTERN.exec(line)) {
    if (match.index > last) tokens.push({ text: line.slice(last, match.index) });
    const value = match[0];
    let color: string | undefined;
    if (value.startsWith('//') || value.startsWith('#')) color = colors.muted;
    else if (value.startsWith('"') || value.startsWith("'") || value.startsWith('`')) color = colors.green;
    else if (/^\d/.test(value)) color = colors.orange;
    else if (KEYWORDS.has(value)) color = colors.magenta;
    else if (/^[A-Z]/.test(value)) color = colors.cyan;
    tokens.push({ text: value, color });
    last = match.index + value.length;
  }
  if (last < line.length) tokens.push({ text: line.slice(last) });
  return tokens;
}

export function isDiffBlock(text: string, lang?: string): boolean {
  if (lang === 'diff' || lang === 'patch') return true;
  const lines = text.split('\n').slice(0, 30);
  let markers = 0;
  for (const line of lines) {
    if (/^(@@ |diff --git |\+\+\+ |--- )/.test(line)) return true;
    if (/^[+-][^+-]/.test(line)) markers++;
  }
  return markers >= 3;
}

function CodeBlock({ text, lang, prose, scale }: { text: string; lang?: string; prose: boolean; scale: number }) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const codeSize = Math.round((prose ? 12.5 : 12) * scale);
  const codeLine = Math.round((prose ? 19 : 18) * scale);
  if (!prose) {
    return <Text selectable style={[styles.code, { fontSize: codeSize, lineHeight: codeLine }]} {...PATH_TEXT_DATA}>{text}</Text>;
  }
  const allLines = text.split('\n');
  const foldable = allLines.length > CODE_FOLD_THRESHOLD;
  const shownLines = foldable && !expanded ? allLines.slice(0, CODE_FOLD_PREVIEW) : allLines;
  const diff = isDiffBlock(text, lang);
  const plainLang = lang === 'txt' || lang === 'text' || lang === 'plain';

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
        <Text style={styles.proseCodeLang}>{diff && !lang ? 'diff' : lang || 'code'}</Text>
        <Pressable onPress={copy} hitSlop={8} accessibilityRole="button" accessibilityLabel="复制代码">
          <Text style={styles.proseCodeCopy}>{copied ? '已复制' : '复制'}</Text>
        </Pressable>
      </View>
      {diff ? (
        <View style={styles.diffLinesWrap}>
          {shownLines.map((line, idx) => {
            const add = line.startsWith('+') && !line.startsWith('+++');
            const del = line.startsWith('-') && !line.startsWith('---');
            const hunk = line.startsWith('@@');
            return (
              <View key={idx} style={[styles.diffRow, add && styles.diffRowAdd, del && styles.diffRowDel, hunk && styles.diffRowHunk]}>
                <Text
                  selectable
                  style={[
                    styles.diffLineText,
                    { fontSize: codeSize, lineHeight: codeLine },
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
      ) : plainLang ? (
        <Text selectable style={[styles.proseCodeBody, { fontSize: codeSize, lineHeight: codeLine }]} {...PATH_TEXT_DATA}>
          {shownLines.join('\n')}
        </Text>
      ) : (
        <Text selectable style={[styles.proseCodeBody, { fontSize: codeSize, lineHeight: codeLine }]} {...PATH_TEXT_DATA}>
          {shownLines.map((line, lineIdx) => (
            <Text key={lineIdx}>
              {tokenizeCodeLine(line).map((tok, tokIdx) => (
                <Text key={tokIdx} style={tok.color ? { color: tok.color } : undefined}>
                  {tok.text}
                </Text>
              ))}
              {lineIdx < shownLines.length - 1 ? '\n' : ''}
            </Text>
          ))}
        </Text>
      )}
      {foldable ? (
        <Pressable
          onPress={() => setExpanded((v) => !v)}
          style={styles.codeFoldButton}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
        >
          <Text style={styles.codeFoldText}>
            {expanded ? '收起代码 ▴' : `展开全部 ${allLines.length} 行代码 ▾`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function TableCard({
  headers,
  rows,
  baseStyle,
  codeStyle,
}: {
  headers: string[];
  rows: string[][];
  baseStyle: TextStyle;
  codeStyle: TextStyle;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tableScroll}>
      <View style={styles.tableCard}>
        <View style={[styles.tableRow, styles.tableHeaderRow]}>
          {headers.map((cell, idx) => (
            <View key={idx} style={[styles.tableCell, idx > 0 && styles.tableCellBorder]}>
              <Inline text={cell} baseStyle={baseStyle} codeStyle={codeStyle} prose extraStyle={styles.tableHeaderText} />
            </View>
          ))}
        </View>
        {rows.map((row, rIdx) => (
          <View key={rIdx} style={[styles.tableRow, styles.tableRowDivided]}>
            {headers.map((_, cIdx) => (
              <View key={cIdx} style={[styles.tableCell, cIdx > 0 && styles.tableCellBorder]}>
                <Inline text={row[cIdx] ?? ''} baseStyle={baseStyle} codeStyle={codeStyle} prose />
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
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
        if (block.kind === 'table') {
          return <TableCard key={index} headers={block.headers} rows={block.rows} baseStyle={baseStyle} codeStyle={inlineCodeStyle} />;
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
              prose={prose}
              extraStyle={[styles.bold, block.level <= 2 && styles.heading, prose && { fontSize: hSize, lineHeight: hLine, marginTop: index > 0 ? 6 : 0 }]}
            />
          );
        }
        if (block.kind === 'quote') {
          return <Inline key={index} text={block.text} baseStyle={baseStyle} codeStyle={inlineCodeStyle} prose={prose} extraStyle={styles.quote} />;
        }
        if (block.kind === 'item') {
          return (
            <View key={index} style={[styles.item, { paddingLeft: block.indent * 14 }]}>
              <Text style={[prose ? styles.proseMarker : styles.marker, { fontSize, lineHeight }]}>{block.marker}</Text>
              <View style={styles.itemText}>
                <Inline text={block.text} baseStyle={baseStyle} codeStyle={inlineCodeStyle} prose={prose} />
              </View>
            </View>
          );
        }
        return block.text.trim()
          ? <Inline key={index} text={block.text} baseStyle={baseStyle} codeStyle={inlineCodeStyle} prose={prose} />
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
  diffLinesWrap: { paddingVertical: 6 },
  diffRow: { paddingHorizontal: 12, paddingVertical: 1 },
  diffRowAdd: { backgroundColor: 'rgba(52, 211, 153, 0.13)' },
  diffRowDel: { backgroundColor: 'rgba(248, 113, 113, 0.13)' },
  diffRowHunk: { backgroundColor: 'rgba(56, 189, 248, 0.08)' },
  diffLineText: { color: colors.inkDim, fontFamily: fonts.mono },
  codeFoldButton: {
    paddingVertical: 8,
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.divider,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
  },
  codeFoldText: { color: colors.inkDim, fontSize: 12, fontWeight: '600' },
  linkRun: { color: colors.blue, textDecorationLine: 'underline' },
  tableScroll: { marginVertical: 4 },
  tableCard: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    backgroundColor: colors.surfaceSunken,
  },
  tableRow: { flexDirection: 'row' },
  tableHeaderRow: { backgroundColor: 'rgba(255, 255, 255, 0.04)' },
  tableRowDivided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  tableCell: { minWidth: 88, maxWidth: 240, paddingHorizontal: 11, paddingVertical: 7 },
  tableCellBorder: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.divider },
  tableHeaderText: { fontWeight: '700', color: colors.ink },
  item: { flexDirection: 'row', gap: 7 },
  marker: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 13, lineHeight: 20, minWidth: 12 },
  proseMarker: { color: colors.muted, minWidth: 14 },
  itemText: { flex: 1 },
  gap: { height: 6 },
  proseGap: { height: 8 },
});

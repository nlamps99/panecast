import { codePointWidth } from '../terminal/cellWidth';
import { plainTerminalRows } from '../terminal/textTools';
import { itemText, type AgentItem } from './sourceStore';
import { visibleUserText } from './conversationVisibility';

/**
 * History of a full-screen agent (Claude Code, Codex) read from its session
 * record instead of its screen. The program draws only what fits on screen
 * and keeps the rest to itself, so the terminal has no scrollback to page
 * through; the record has every message and tool call, needs nothing from
 * the program's window, and reads the same for any number of viewers.
 *
 * Rows are drawn in the program's own terminal style (❯ prompt, ⏺ reply or
 * tool call, ⎿ result, colored diff lines) and wrapped to the terminal's
 * columns so they line up with the live screen below them.
 */

const RESET = '\u001b[0m', BOLD = '\u001b[1m', DIM = '\u001b[2m', GREEN = '\u001b[32m', RED = '\u001b[31m', GRAY = '\u001b[90m';
const OUTPUT_ROWS = 12;
const DIFF_ROWS = 40;

/** Shown above the live screen while the newest reply is still being written to the record. */
export const RECORD_WRITING_NOTICE = `${GRAY}  …这条回复还在输出，写完后可往上翻到完整内容${RESET}`;

/** One logical line as rows of at most `columns` cells; continuation rows start with `indent`. */
export function wrapCells(text: string, columns: number, indent = ''): string[] {
  const width = Math.max(8, columns);
  const indentWidth = cellWidth(indent);
  const rows: string[] = [];
  let row = '', used = 0;
  for (const char of text.replace(/\t/g, '  ')) {
    const w = codePointWidth(char.codePointAt(0) ?? 0);
    if (used + w > width && row.trim()) {
      rows.push(row.trimEnd());
      row = indent; used = indentWidth;
    }
    row += char; used += w;
  }
  rows.push(row.trimEnd());
  return rows;
}

function cellWidth(text: string): number {
  let total = 0;
  for (const char of text) total += codePointWidth(char.codePointAt(0) ?? 0);
  return total;
}

/** Markdown the program would have rendered: emphasis and code markers dropped, headings bold. */
function prose(text: string): { text: string; style: string }[] {
  let fence = false;
  return text.replace(/\r\n/g, '\n').split('\n').map((line) => {
    if (/^\s*```/.test(line)) { fence = !fence; return { text: '', style: '' }; }
    if (fence) return { text: line, style: DIM };
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    const plain = (heading ? heading[1] : line).replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`]+)`/g, '$1');
    return { text: plain, style: heading ? BOLD : '' };
  }).filter((line, index, all) => line.text !== '' || (index > 0 && all[index - 1].text !== ''));
}

/** Rows for a block whose first row starts with `marker` and later rows are indented under it. */
function block(lines: { text: string; style: string }[], columns: number, marker: string, markerStyle: string): string[] {
  const rows: string[] = [];
  lines.forEach((line, index) => {
    const prefix = index === 0 ? `${marker} ` : '  ';
    wrapCells(prefix + line.text, columns, '  ').forEach((row, part) => {
      const first = index === 0 && part === 0;
      const rest = first ? row.slice(marker.length) : row;
      const body = line.style ? `${line.style}${rest}${RESET}` : rest;
      rows.push(first ? `${markerStyle}${marker}${RESET}${body}` : body);
    });
  });
  return rows;
}

/** Ends a shortened block; tapping it shows the rest (`RecordRows.expandable`). */
const more = (hidden: number) => `${DIM}     … 还有 ${hidden} 行，点按展开${RESET}`;

/** Tool output under its call, first rows only unless expanded, as the program shows it. */
function output(text: string, columns: number, limit = OUTPUT_ROWS): string[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  if (!text.trim()) return [];
  const rows: string[] = [];
  lines.slice(0, limit).forEach((line, index) => {
    for (const row of wrapCells((index === 0 ? '  ⎿  ' : '     ') + line, columns, '     ')) rows.push(`${DIM}${row}${RESET}`);
  });
  if (lines.length > limit) rows.push(more(lines.length - limit));
  return rows;
}

function diff(text: string, columns: number, limit = DIFF_ROWS): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter((line) => !/^(\+\+\+|---|diff |index )/.test(line));
  const rows: string[] = [];
  for (const line of lines.slice(0, limit)) {
    const color = line.startsWith('+') ? GREEN : line.startsWith('-') ? RED : DIM;
    for (const row of wrapCells(`     ${line}`, columns, '       ')) rows.push(`${color}${row}${RESET}`);
  }
  if (lines.length > limit) rows.push(more(lines.length - limit));
  return rows;
}

function toolTitle(item: AgentItem): string {
  const command = (item.command ?? '').replace(/\s+/g, ' ').trim();
  const name = item.tool || (item.type === 'commandExecution' ? 'Bash' : '工具');
  if (item.type === 'mcpToolCall') return `${item.server ?? ''} - ${item.tool ?? ''}${item.status ? ` (${item.status})` : ''}`;
  return command ? `${name}(${command.length > 200 ? `${command.slice(0, 200)}…` : command})` : name;
}

/** The rows one record item draws as; `expanded` shows tool output and diffs in full. */
export function itemRows(item: AgentItem, columns: number, expanded = false): string[] {
  const all = expanded ? Number.MAX_SAFE_INTEGER : undefined;
  switch (item.type) {
    case 'userMessage': {
      // As the program shows it: its own notes (task notifications, command output) are not the person's words; a slash command reads as typed.
      const text = (visibleUserText(itemText(item)) ?? '').trim();
      return text ? block(text.split('\n').map((line) => ({ text: line, style: '' })), columns, '❯', GRAY) : [];
    }
    case 'agentMessage': case 'plan': {
      const lines = prose(itemText(item).trim());
      return lines.length ? block(lines, columns, '⏺', '') : [];
    }
    case 'commandExecution': case 'toolExecution': case 'mcpToolCall': {
      const failed = /fail|error/i.test(item.status ?? '');
      return [...block([{ text: toolTitle(item), style: BOLD }], columns, '⏺', failed ? RED : GREEN),
        ...output(item.aggregatedOutput || (item.type === 'toolExecution' ? item.text ?? '' : ''), columns, all)];
    }
    case 'fileChange':
      return (item.changes ?? []).flatMap((change) => [...block([{ text: `Update(${change.path})`, style: BOLD }], columns, '⏺', GREEN), ...diff(change.diff ?? '', columns, all)]);
    default:
      return [];
  }
}

const drawn = new WeakMap<AgentItem, { columns: number; expanded: boolean; rows: string[] }>();
const MORE = /… 还有 \d+ 行，点按展开/;

/** Rows for a record, which rows expand which item when tapped, and which rows are messages (not tool calls or blanks). */
export type RecordRows = { rows: string[]; expandable: Map<number, string>; messages: boolean[] };

/** Record items as terminal rows, oldest first, a blank row between items. */
export function recordRows(items: readonly AgentItem[], columns: number, expanded: ReadonlySet<string> = new Set()): string[] {
  return recordLayout(items, columns, expanded).rows;
}

export function recordLayout(items: readonly AgentItem[], columns: number, expanded: ReadonlySet<string> = new Set()): RecordRows {
  const rows: string[] = [];
  const messages: boolean[] = [];
  const expandable = new Map<number, string>();
  for (const item of items) {
    const message = item.type === 'agentMessage' || item.type === 'userMessage' || item.type === 'plan';
    const open = expanded.has(item.id);
    let cached = drawn.get(item);
    if (!cached || cached.columns !== columns || cached.expanded !== open) { cached = { columns, expanded: open, rows: itemRows(item, columns, open) }; drawn.set(item, cached); }
    if (!cached.rows.length) continue;
    if (rows.length) { rows.push(''); messages.push(false); }
    for (const row of cached.rows) {
      if (!open && MORE.test(row)) expandable.set(rows.length, item.id);
      rows.push(row);
      messages.push(message);
    }
  }
  return { rows, expandable, messages };
}

/**
 * How many rows at the end of the history the screen repeats at its top:
 * the item cut off by the screen's top edge, where both draw the same lines.
 * Only an exact run (blank rows aside) counts, so nothing else is trimmed.
 */
export function seamOverlap(rows: readonly string[], screenRows: readonly string[]): number {
  const text = (row: string) => plainTerminalRows([row])[0].trim();
  const screen = screenRows.slice(0, 40).map(text).filter(Boolean);
  let best = 0;
  for (let length = 1; length <= Math.min(screen.length, 40); length++) {
    // The history's last `length` non-blank rows must equal the screen's first `length`.
    let index = rows.length - 1, matched = 0, start = rows.length;
    for (let i = length - 1; i >= 0 && index >= 0; index--) {
      const row = text(rows[index]);
      if (!row) continue;
      if (row !== screen[i]) break;
      matched++; i--; start = index;
    }
    if (matched === length) best = rows.length - start;
  }
  return best;
}

const letters = (text: string) => text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '');

/** Fewer letters than this in common is taken as chance, not the same text. */
const MIN_SHARED_LETTERS = 24;

/**
 * Web addresses, left out when comparing: Claude Code shows a Markdown
 * link's words and hides its address, while the record keeps both.
 */
const ADDRESS = /https?:\/\/[^\s)）\]>"'」]+/g;

/** Where the last rows holding about `wanted` letters and digits start (codes and addresses not counted). */
function rowsHolding(rows: readonly string[], wanted: number): number {
  let from = rows.length, count = 0;
  while (from > 0 && count < wanted) count += letters(plainTerminalRows([rows[--from]])[0].replace(ADDRESS, '')).length;
  return from;
}

/** Rows as one run of text (each row trimmed, so a wrapped address stays whole), without addresses, as letters and digits; `owner`: each letter's row. */
function lettersOfRows(rows: readonly string[]): { text: string; owner: number[] } {
  const plain = plainTerminalRows([...rows]);
  let joined = '';
  const rowOf: number[] = [];
  plain.forEach((row, index) => {
    const trimmed = row.normalize('NFKC').trim();
    joined += trimmed;
    for (let i = 0; i < trimmed.length; i++) rowOf.push(index);
  });
  const dropped = new Uint8Array(joined.length);
  for (const match of joined.matchAll(ADDRESS)) dropped.fill(1, match.index, match.index + match[0].length);
  let text = '';
  const owner: number[] = [];
  for (let i = 0; i < joined.length; i++) {
    if (dropped[i] || !/[\p{L}\p{N}]/u.test(joined[i])) continue;
    text += joined[i];
    owner.push(rowOf[i]);
  }
  return { text, owner };
}

/**
 * How many rows at the end of the history the screen shows again at its
 * top, comparing letters and digits only: the program draws its text with
 * other marks, bullets and line breaks than the record does, so an item
 * whose start has scrolled off the screen (a long reply) still meets its
 * own end. The rows from where the shared text starts are dropped.
 */
export function letterOverlap(rows: readonly string[], screenRows: readonly string[]): number {
  const screen = lettersOfRows(screenRows).text;
  if (screen.length < MIN_SHARED_LETTERS) return 0;
  // The history's last rows (enough of them to hold the screen's text), as letters, with the row each came from.
  const from = rowsHolding(rows, screen.length + 200);
  const history = lettersOfRows(rows.slice(from));
  const keep = Math.min(history.text.length, screen.length);
  const tail = [...history.text.slice(history.text.length - keep)];
  const owner = history.owner.slice(history.owner.length - keep).map((row) => row + from);
  // The longest start of the screen that ends the history (prefix function over screen + separator + tail).
  const text = [...screen, '\u0000', ...tail];
  const fail = new Array<number>(text.length).fill(0);
  for (let i = 1; i < text.length; i++) {
    let k = fail[i - 1];
    while (k > 0 && text[i] !== text[k]) k = fail[k - 1];
    if (text[i] === text[k]) k++;
    fail[i] = k;
  }
  const shared = fail[text.length - 1];
  if (shared < MIN_SHARED_LETTERS) return 0;
  return rows.length - owner[owner.length - shared];
}

/**
 * Where the screen's top lines are found near the end of the history, when
 * the two do not meet letter for letter: the program draws lines the record
 * does not have between items (「Churned for 8m 51s」, 「Ran 3 shell commands」).
 * The screen's first line long enough to tell apart, and two more of the
 * next few, must be found in order near the end (the program's own lines
 * among them are passed over); the history is cut where the first starts.
 */
export function anchorOverlap(rows: readonly string[], screenRows: readonly string[], messages?: readonly boolean[]): number {
  const lines = plainTerminalRows([...screenRows]).map((line) => letters(line.replace(ADDRESS, ''))).filter((line) => line.length >= 12).slice(0, 6).map((line) => line.slice(0, 40));
  if (lines.length < 3) return 0;
  const from = rowsHolding(rows, lettersOfRows(screenRows).text.length * 3 + 2000);
  const history = lettersOfRows(rows.slice(from));
  for (let at = history.text.lastIndexOf(lines[0]); at >= 0; at = at > 0 ? history.text.lastIndexOf(lines[0], at - 1) : -1) {
    let next = at + lines[0].length, confirmed = 0;
    for (const line of lines.slice(1)) {
      const where = history.text.indexOf(line, next);
      if (where < 0) continue;
      next = where + line.length;
      if (++confirmed === 2) break;
    }
    if (confirmed < 2) continue;
    // Cut only what the screen shows: most of the message rows dropped must be found on it
    // (tool calls are drawn folded there, so their rows are not counted).
    const cut = history.owner[at] + from;
    const screen = lettersOfRows(screenRows).text;
    const dropped = plainTerminalRows(rows.slice(cut)).filter((_, index) => !messages || messages[cut + index])
      .map((row) => letters(row.replace(ADDRESS, ''))).filter((row) => row.length >= 12);
    const shown = dropped.filter((row) => screen.includes(row.slice(0, 24))).length;
    return dropped.length && shown / dropped.length >= 0.7 ? rows.length - cut : 0;
  }
  return 0;
}

/** Text the program shows at the start of an item, letters and digits only. */
function probe(item: AgentItem): string {
  const source = item.type === 'commandExecution' || item.type === 'toolExecution' ? item.command || item.tool || ''
    : item.type === 'fileChange' ? item.changes?.[0]?.path ?? ''
      : item.type === 'mcpToolCall' ? `${item.server ?? ''}${item.tool ?? ''}`
        : item.type === 'userMessage' ? visibleUserText(itemText(item)) ?? '' : itemText(item);
  const line = source.split('\n').map((candidate) => candidate.replace(ADDRESS, '')).find((candidate) => letters(candidate).length >= 4) ?? '';
  return letters(line).slice(0, 16);
}

/** Messages are on screen as written; tool calls often are not (Claude Code folds them into 「Ran 3 commands」), nor the agent's own notes. */
const written = (item: AgentItem) => item.type === 'agentMessage' || (item.type === 'userMessage' && visibleUserText(itemText(item)) !== null);

/**
 * How many of the newest items the live screen already shows. Walking up
 * from the newest, each item found must appear above the one found before
 * it, so repeated phrases elsewhere on screen cannot hide older items. A
 * tool call not found does not end the walk: it is usually shown folded
 * (「Ran 3 shell commands」), and is taken as on screen when an older item is
 * found above it. A message is shown as written, so one not found ends the
 * walk there, except among the newest before anything is found (a queued
 * message or the agent's own notes are not drawn yet).
 * The item cut off at the top of the screen is not counted: its rest stays
 * in the history, a little overlap rather than a gap.
 */
export function itemsOnScreen(items: readonly AgentItem[], screenRows: readonly string[]): number {
  const screen = lettersOfRows(screenRows).text;
  let end = screen.length, counted = 0, pending = 0, missed = 0;
  for (let index = items.length - 1; index >= 0 && end > 0; index--) {
    const item = items[index];
    const text = probe(item);
    const at = text.length >= 4 ? screen.lastIndexOf(text, end - 1) : -1;
    if (at < 0) {
      if (written(item) && text.length >= 4 && (counted > 0 || ++missed >= 4)) break;
      pending++;
      continue;
    }
    end = at; counted += pending + 1; pending = 0; missed = 0;
  }
  return counted;
}

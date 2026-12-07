import { FLAG_DIM, FLAG_HIDDEN, parseAnsiRow } from '../terminal/ansi';

/**
 * The bottom of a terminal, as 纯净 shows it under the conversation: what
 * the agent's own prompt area says (Claude Code's ❯ box, Codex's › composer),
 * or the shell prompt once no agent runs there, so the view never ends in
 * nothing. Read from the live screen.
 *
 * - `status`: the agent's working line ("Pondering… (2m 53s · ↓ 14.9k tokens)"),
 *   split into the words and the parenthesised details.
 * - `input`: text sitting in the agent's prompt, not sent yet; '' when empty
 *   or showing the agent's grey placeholder.
 * - `hint`: the line under the prompt (mode, model, "esc to interrupt").
 */
export type TerminalFooter =
  | { kind: 'agent'; agent: 'claude' | 'codex'; busy: boolean; status: { text: string; detail: string | null } | null; input: string; hint: string | null }
  | { kind: 'shell'; line: string }
  | { kind: 'other'; line: string };

const RULE = /^─{8,}/;
const CLAUDE_SPINNER = /^[·✢✳✶✻✽*]\s+(\S.*?…)\s*(?:\((.+)\))?\s*$/;
const CODEX_STATUS = /^[•◦]\s+(\S.*?)\s*\((\d[^)]*esc to interrupt[^)]*)\)\s*$/;
const PLACEHOLDER = /^(?:Ask Codex to do anything|Find and fix a bug in @|Explain this codebase|Summarize recent commits|Implement \{feature\}|Write tests for @|Improve documentation in @|Run \/review on my current changes|Use \/skills to list available skills|Try ")/;
const SHELL = /[%$#>»❯]$|^➜\s/;
const STATUS_LOOKBACK = 12;

/** `dim`: everything after the first mark is dim, as agents draw a placeholder. */
type Line = { text: string; dim: boolean };

function lines(rows: readonly string[]): Line[] {
  return rows.map((row) => {
    const cells = parseAnsiRow(row);
    const shown = cells.filter((cell) => cell.text.trim() && !(cell.attr.flags & FLAG_HIDDEN));
    return { text: cells.map((cell) => cell.attr.flags & FLAG_HIDDEN ? ' ' : cell.text).join('').trimEnd(), dim: shown.length > 1 && shown.slice(1).every((cell) => cell.attr.flags & FLAG_DIM) };
  });
}

/** The working line just above the prompt: lines at column 0, skipping indented ones (tips, todo lists, notices). */
function statusAbove(all: Line[], index: number, pattern: RegExp): { text: string; detail: string | null } | null {
  for (let i = index - 1; i >= Math.max(0, index - STATUS_LOOKBACK); i--) {
    const text = all[i].text;
    if (!text.trim() || /^\s/.test(text)) continue;
    const match = pattern.exec(text);
    return match ? { text: match[1], detail: match[2]?.trim() || null } : null;
  }
  return null;
}

/** Strips the prompt mark and drops a placeholder: dim text where colours came through, known wording otherwise. */
function promptText(first: Line, rest: Line[], mark: RegExp): string {
  const head = first.text.replace(mark, '');
  if (first.dim || PLACEHOLDER.test(head.trim())) return '';
  return [head, ...rest.map((line) => line.text.trim())].join('\n').trim();
}

function claude(all: Line[]): TerminalFooter | null {
  for (let top = all.length - 2; top >= 0; top--) {
    if (!RULE.test(all[top].text.trim()) || !/^[❯!#>]/.test(all[top + 1].text)) continue;
    let bottom = top + 2;
    while (bottom < all.length && !RULE.test(all[bottom].text.trim())) bottom++;
    const hint = all.slice(bottom + 1).find((line) => line.text.trim())?.text.trim() ?? null;
    const status = statusAbove(all, top, CLAUDE_SPINNER);
    const busy = Boolean(status) || /esc to interrupt/i.test(hint ?? '');
    return { kind: 'agent', agent: 'claude', busy, status, input: promptText(all[top + 1], all.slice(top + 2, bottom), /^[❯!#>]\s?/), hint };
  }
  return null;
}

function codex(all: Line[]): TerminalFooter | null {
  for (let at = all.length - 1; at >= 0; at--) {
    if (!/^›(?:\s|$)/.test(all[at].text)) continue;
    // The composer is the last thing at column 0; one in the history has the reply after it.
    if (all.slice(at + 1).some((line) => /^\S/.test(line.text))) return null;
    let end = at + 1;
    while (end < all.length && all[end].text.trim()) end++;
    const hint = all.slice(end).find((line) => line.text.trim())?.text.trim() ?? null;
    const status = statusAbove(all, at, CODEX_STATUS);
    return { kind: 'agent', agent: 'codex', busy: Boolean(status), status, input: promptText(all[at], all.slice(at + 1, end), /^›\s?/), hint };
  }
  return null;
}

export function terminalFooter(rows: readonly string[]): TerminalFooter | null {
  const all = lines(rows);
  while (all.length && !all.at(-1)!.text.trim()) all.pop();
  if (!all.length) return null;
  const agent = claude(all) ?? codex(all);
  if (agent) return agent;
  const line = all.at(-1)!.text.trim();
  return SHELL.test(line) ? { kind: 'shell', line } : { kind: 'other', line };
}

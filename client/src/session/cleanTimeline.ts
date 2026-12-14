import type { AgentImage, AgentItem } from './sourceStore';
import { itemText } from './sourceStore';

/**
 * The 纯净 view of a conversation: what the person said and what the agent
 * wrote, with each run of tool calls between them folded into one line
 * ("运行了 3 个命令 · 读了 2 个文件") that opens into one line per call.
 * The agent's own process messages stay: they say what it is doing.
 */
export type CleanTool = { item: AgentItem; verb: string; summary: string; running: boolean; failed: boolean };
export type CleanRow =
  | { kind: 'user'; key: string; text: string; images?: readonly AgentImage[] }
  | { kind: 'text'; key: string; text: string; images?: readonly AgentImage[] }
  | { kind: 'tools'; key: string; tools: CleanTool[]; summary: string; running: boolean; failed: boolean };

const RUNNING = new Set(['inProgress', 'in_progress', 'running', 'pending']);
const FAILED = new Set(['failed', 'error', 'declined']);
const firstLine = (text: string, limit = 160) => { const line = text.split('\n').find((l) => l.trim()) ?? ''; return line.length > limit ? `${line.slice(0, limit - 1)}…` : line; };

/** One call: its kind (for the folded line's counts) and a line saying what it did. */
export function describeTool(item: AgentItem): CleanTool {
  const tool = (item.tool ?? '').trim();
  const running = RUNNING.has(item.status ?? ''), failed = FAILED.has(item.status ?? '');
  const detail = firstLine(item.command ?? '') || firstLine(item.text ?? '');
  let verb: string, summary: string;
  if (item.type === 'commandExecution') { verb = '命令'; summary = `$ ${firstLine(item.command ?? '') || tool || '命令'}`; }
  else if (item.type === 'fileChange') {
    verb = '改文件';
    const paths = (item.changes ?? []).map((change) => change.path).filter(Boolean);
    summary = `改 ${paths.slice(0, 3).join('、') || detail || '文件'}${paths.length > 3 ? ` 等 ${paths.length} 个` : ''}`;
  } else if (item.type === 'mcpToolCall') { verb = '外部工具'; summary = `${item.server ?? ''} · ${tool}`.replace(/^ · /, ''); }
  else if (/^(Read|View|NotebookRead)$/i.test(tool)) { verb = '读文件'; summary = `读 ${detail || '文件'}`; }
  else if (/^(Grep|Glob|Search|LS|List)$/i.test(tool)) { verb = '搜索'; summary = `搜索 ${detail}`.trim(); }
  else if (/^(WebSearch|WebFetch|web_search|fetch)$/i.test(tool)) { verb = '联网'; summary = `${tool} ${detail}`.trim(); }
  else if (/^(Agent|Task|Subagent)$/i.test(tool)) { verb = '子任务'; summary = `子任务 ${detail}`.trim(); }
  else if (/^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(tool)) { verb = '改文件'; summary = `改 ${detail || '文件'}`; }
  else { verb = '工具'; summary = [tool || '工具', detail].filter(Boolean).join(' '); }
  return { item, verb, summary, running, failed };
}

const VERBS: [string, (n: number) => string][] = [
  ['命令', (n) => `运行了 ${n} 个命令`], ['改文件', (n) => `改了 ${n} 个文件`], ['读文件', (n) => `读了 ${n} 个文件`], ['搜索', (n) => `搜索 ${n} 次`],
  ['联网', (n) => `联网 ${n} 次`], ['子任务', (n) => `${n} 个子任务`], ['外部工具', (n) => `外部工具 ${n} 次`], ['工具', (n) => `其他工具 ${n} 次`],
];

export function toolsSummary(tools: readonly CleanTool[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) counts.set(tool.verb, (counts.get(tool.verb) ?? 0) + 1);
  return VERBS.filter(([verb]) => counts.has(verb)).map(([verb, say]) => say(counts.get(verb)!)).join(' · ');
}

/** What a call's line opens into: its output (a command's without the command repeated), a change's diff. */
export function toolOutput(item: AgentItem): string {
  if (item.type === 'commandExecution') return item.aggregatedOutput?.trim() || '（没有输出）';
  if (item.type === 'toolExecution') return (item.aggregatedOutput || item.text || item.command || '').trim() || '（没有输出）';
  return itemText(item).trim() || '（没有输出）';
}

/** Rows, oldest first. A tool run's key follows the message before it, so new calls do not close an open run. */
export function cleanTimeline(items: readonly AgentItem[]): CleanRow[] {
  const rows: CleanRow[] = [];
  let tools: CleanTool[] = [], anchor = 'start';
  const flush = () => {
    if (!tools.length) return;
    rows.push({ kind: 'tools', key: `tools:${anchor}`, tools, summary: toolsSummary(tools), running: tools.some((t) => t.running), failed: tools.some((t) => t.failed) });
    tools = [];
  };
  for (const item of items) {
    if (item.type === 'userMessage' || item.type === 'agentMessage' || item.type === 'plan') {
      const text = itemText(item).trim();
      if (!text && !item.images?.length) continue;
      flush();
      const images = item.images?.length ? item.images : undefined;
      rows.push(item.type === 'userMessage'
        ? { kind: 'user', key: item.id, text, ...(images ? { images } : {}) }
        : { kind: 'text', key: item.id, text, ...(images ? { images } : {}) });
      anchor = item.id;
    } else tools.push(describeTool(item));
  }
  flush();
  return rows;
}

/** What the agent is doing now, for the line under the newest row: the call under way, or thinking. */
export function currentActivity(items: readonly AgentItem[]): string {
  const last = items.at(-1);
  if (!last || last.type === 'userMessage' || last.type === 'agentMessage' || last.type === 'plan') return '正在思考…';
  const tool = describeTool(last);
  return tool.verb === '命令' ? `正在运行 ${tool.summary.replace(/^\$ /, '')}` : `正在${tool.summary}`;
}

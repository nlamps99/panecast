import { cleanTimeline, currentActivity, describeTool, toolOutput } from '../cleanTimeline';
import { inlineRuns, markdownBlocks } from '../../ui/MarkdownLite';
import type { AgentItem } from '../sourceStore';

const user = (id: string, text: string): AgentItem => ({ id, type: 'userMessage', content: [{ type: 'text', text }] });
const say = (id: string, text: string): AgentItem => ({ id, type: 'agentMessage', text });
const bash = (id: string, command: string, status = 'completed'): AgentItem => ({ id, type: 'commandExecution', command, aggregatedOutput: 'out', status, tool: 'Bash' });
const read = (id: string, path: string): AgentItem => ({ id, type: 'toolExecution', tool: 'Read', command: path });
const edit = (id: string, path: string): AgentItem => ({ id, type: 'fileChange', changes: [{ path }] });

describe('the clean log', () => {
  it('keeps what was said and folds each run of calls into one line', () => {
    const rows = cleanTimeline([user('u1', '修一下登录'), say('a1', '先看看代码。'), bash('c1', 'git status'), read('r1', 'src/login.ts'), bash('c2', 'npm test'),
      edit('e1', 'src/login.ts'), say('a2', '改好了，测试通过。'), user('u2', '  ')]);
    expect(rows.map((row) => row.kind === 'tools' ? `[${row.summary}]` : row.text)).toEqual(['修一下登录', '先看看代码。', '[运行了 2 个命令 · 改了 1 个文件 · 读了 1 个文件]', '改好了，测试通过。']);
    const tools = rows[2];
    expect(tools.kind === 'tools' && tools.tools.map((tool) => tool.summary)).toEqual(['$ git status', '读 src/login.ts', '$ npm test', '改 src/login.ts']);
    expect(tools.key).toBe('tools:a1');
  });

  it('says what is running now, and marks running and failed runs', () => {
    expect(currentActivity([say('a', 'x'), bash('c', 'npm test\n--watch', 'inProgress')])).toBe('正在运行 npm test');
    expect(currentActivity([say('a', 'x')])).toBe('正在思考…');
    const [row] = cleanTimeline([bash('c', 'a', 'failed'), bash('d', 'b', 'inProgress')]);
    expect(row.kind === 'tools' && [row.running, row.failed]).toEqual([true, true]);
    expect(describeTool({ id: 'w', type: 'toolExecution', tool: 'WebSearch', command: 'tauri drag' }).summary).toBe('WebSearch tauri drag');
    expect(describeTool({ id: 'x', type: 'toolExecution', tool: 'TodoWrite' }).verb).toBe('工具');
    expect([toolOutput(bash('c', 'git status')), toolOutput({ id: 'e', type: 'commandExecution', command: 'true' })]).toEqual(['out', '（没有输出）']);
  });
});

describe('Markdown in replies', () => {
  it('draws headings, lists, quotes and code without their marks', () => {
    const blocks = markdownBlocks('## 结果\n- 第一点 **重要**\n  1. 子项\n> 引用\n```js\nconst a = 1;\n```\n普通一行');
    expect(blocks.map((block) => block.kind)).toEqual(['heading', 'item', 'item', 'quote', 'code', 'line']);
    expect(blocks[2]).toMatchObject({ marker: '1.', indent: 1 });
    expect(blocks[4]).toEqual({ kind: 'code', text: 'const a = 1;' });
    expect(inlineRuns('用 `npm test` 跑 **全部** 测试')).toEqual([{ text: '用 ' }, { text: 'npm test', code: true }, { text: ' 跑 ' }, { text: '全部', bold: true }, { text: ' 测试' }]);
  });
});

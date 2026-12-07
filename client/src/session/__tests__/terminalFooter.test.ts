import { terminalFooter } from '../terminalFooter';

const rule = '─'.repeat(60);
const notice = `${' '.repeat(40)}✔ Update installed · restart to apply`;

describe('terminal footer', () => {
  it('reads a working Claude Code: its spinner line, empty prompt and mode line', () => {
    expect(terminalFooter([
      '⏺ Seeing how reply metadata links to the user message',
      '  ⎿  $ sed -n 1,60p models.py',
      '',
      '✶ Pondering… (2m 53s · ↓ 14.9k tokens · still thinking with max effort)',
      '  ⎿  Tip: Use /btw to ask a side question without interrupting Claude',
      notice,
      rule,
      '❯ ',
      rule,
      '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt',
      '',
    ])).toEqual({ kind: 'agent', agent: 'claude', busy: true, input: '', hint: '⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt',
      status: { text: 'Pondering…', detail: '2m 53s · ↓ 14.9k tokens · still thinking with max effort' } });
  });

  it('reads an idle Claude Code with unsent text, and does not take an old message for the prompt', () => {
    expect(terminalFooter([
      '❯ 已经开始了吗？',
      '',
      '⏺ Compacted while idle',
      notice,
      `${'─'.repeat(50)} 记忆 ─`,
      '❯ 顺手补上吧',
      '  第二行',
      rule,
      '  ⏵⏵ auto mode on (shift+tab to cycle)',
    ])).toEqual({ kind: 'agent', agent: 'claude', busy: false, status: null, input: '顺手补上吧\n第二行', hint: '⏵⏵ auto mode on (shift+tab to cycle)' });
  });

  it('treats a spinner without its line as working when the mode line says so', () => {
    expect(terminalFooter([rule, '❯ ', rule, '  esc to interrupt'])).toMatchObject({ busy: true, status: null });
  });

  it('reads Codex: placeholder, model line and its working line', () => {
    const idle = ['• 已打开 HY GPU Live 终端窗口。', '', '  Worked for 3m 26s • 8:17 PM', '', '› Ask Codex to do anything', '',
      '  GPT-6.2-Sol max · ~/code', '  ← for agents · ? for shortcuts'];
    expect(terminalFooter(idle)).toEqual({ kind: 'agent', agent: 'codex', busy: false, status: null, input: '', hint: 'GPT-6.2-Sol max · ~/code' });
    const working = ['› 跑一下测试', '', '• Running tests (12s • esc to interrupt)', '', '› 再看看日志', '', '  GPT-6.2-Sol max · ~/code'];
    expect(terminalFooter(working)).toMatchObject({ busy: true, status: { text: 'Running tests', detail: '12s • esc to interrupt' }, input: '再看看日志' });
  });

  it('drops a placeholder shown dim, whatever it says', () => {
    expect(terminalFooter([rule, '❯ \x1b[2mTry "write a test for scheduler.ts"\x1b[0m', rule])).toMatchObject({ input: '' });
    expect(terminalFooter([rule, '❯ \x1b[2m随便写点\x1b[0m', rule])).toMatchObject({ input: '' });
  });

  it('shows the shell prompt once no agent runs, and the last line otherwise', () => {
    expect(terminalFooter(['Last login: Thu Dec  3 20:27:42 on ttys060', '(base) nzx@mac 任务 %', '', ''])).toEqual({ kind: 'shell', line: '(base) nzx@mac 任务 %' });
    expect(terminalFooter(['➜  panecast git:(main) ✗'])).toEqual({ kind: 'shell', line: '➜  panecast git:(main) ✗' });
    expect(terminalFooter(['Compiling panecast v0.2.28', '   Building [=====>   ] 120/300'])).toEqual({ kind: 'other', line: 'Building [=====>   ] 120/300' });
    expect(terminalFooter(['', '  '])).toBeNull();
  });

  it('does not take a Codex message in the history for the composer', () => {
    expect(terminalFooter(['› 跑一下测试', '', '• 测试都通过了。'])).toEqual({ kind: 'other', line: '• 测试都通过了。' });
  });
});

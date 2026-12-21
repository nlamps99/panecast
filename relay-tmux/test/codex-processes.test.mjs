import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexProcesses } from '../src/hub/codex-processes.mjs';

const workspace = 'CFC1DDF0-BE09-4C3E-B2AB-6202D106387B';
const surface = 'DA40EE03-F887-40B2-AB92-70A82C367BF8';
const tuiTerminal = 'term_336121e1d0b274acde1db66ac13ca339';
const threadId = '01a29264-061e-7841-acb7-e4088f03e1ff';

function fakeRun(processes) {
  return async (file, args) => {
    if (file === 'pgrep') {
      const pids = Object.entries(processes).filter(([, p]) => p.comm.split('/').at(-1) === args[1]).map(([pid]) => pid);
      if (!pids.length) throw Object.assign(new Error('no match'), { code: 1, stdout: '' });
      return { stdout: pids.join('\n') + '\n' };
    }
    const pid = args[args.indexOf('-p') + 1], p = processes[pid];
    if (!p) throw Object.assign(new Error('gone'), { stdout: '' });
    if (file === 'ps' && args[0] === 'ww') return { stdout: `${p.command}\n` };
    if (file === 'ps' && args[0] === 'eww') return { stdout: `${p.command} ${p.env}\n` };
    if (file === 'lsof') return { stdout: (p.files ?? []).map((path) => `n${path}`).join('\n') };
    throw new Error(`unexpected ${file}`);
  };
}

test('CodexProcesses finds interactive Codex TUI sessions by thread writer lock and ignores app-server', async () => {
  const env = `CMUX_WORKSPACE_ID=${workspace} CMUX_SURFACE_ID=${surface} CMUX_TUI_TERMINAL_ID=${tuiTerminal}`;
  const codex = new CodexProcesses(fakeRun({
    100: {
      comm: '/opt/homebrew/bin/codex',
      command: 'codex app-server --listen unix:///tmp/codex.sock',
      env,
      files: ['/Users/x/.codex/thread-writer-locks/00000000-0000-4000-8000-000000000001.lock'],
    },
    200: {
      comm: '/opt/homebrew/bin/codex',
      command: 'codex --dangerously-bypass-approvals-and-sandbox',
      env,
      files: [`/Users/x/.codex/thread-writer-locks/${threadId}.lock`],
    },
  }));
  // Matches both classic cmux UUID and cmux 2.0 term_ ID on a dual-stack terminal.
  assert.deepEqual(await codex.binding(workspace, surface), {
    kind: 'codex',
    checkpoint_id: threadId,
    execution_location: 'local',
  });
  assert.deepEqual(await codex.binding('ws_12345678', tuiTerminal), {
    kind: 'codex',
    checkpoint_id: threadId,
    execution_location: 'local',
  });
  assert.equal(await codex.binding(workspace, '00000000-0000-4000-8000-000000000099'), null);
});

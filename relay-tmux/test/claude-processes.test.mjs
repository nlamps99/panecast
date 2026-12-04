import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeProcesses } from '../src/hub/claude-processes.mjs';

const surface = 'A1B2C3D4-0000-4000-8000-000000000001', other = 'A1B2C3D4-0000-4000-8000-000000000002';
const older = '11111111-1111-4111-8111-111111111111', current = '22222222-2222-4222-8222-222222222222', nested = '33333333-3333-4333-8333-333333333333';

async function home(t, sessions) {
  const directory = await mkdtemp(join(tmpdir(), 'panecast-claude-processes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'sessions'));
  for (const [pid, value] of Object.entries(sessions)) await writeFile(join(directory, 'sessions', `${pid}.json`), typeof value === 'string' ? value : JSON.stringify({ pid: Number(pid), ...value }));
  return directory;
}

/** `ps` over the given processes; counts calls so caching shows. */
function fakeRun(processes) {
  const run = async (file, args) => {
    run.calls++;
    assert.equal(file, 'ps');
    const pids = args[args.indexOf('-p') + 1].split(',');
    const lines = pids.filter((pid) => processes[pid]).map((pid) => `${pid} ${processes[pid].command}${args[0] === 'eww' ? ` ${processes[pid].env}` : ''}`);
    if (lines.length < pids.length) throw Object.assign(new Error('some exited'), { code: 1, stdout: lines.join('\n') + '\n' });
    return { stdout: lines.join('\n') + '\n' };
  };
  run.calls = 0;
  return run;
}

test('the Claude Code running in a terminal names its session, newest process first', async (t) => {
  const claudeHome = await home(t, {
    101: { sessionId: older, kind: 'interactive', startedAt: 1000 },
    // /clear moved this process to a new session; the file says so.
    202: { sessionId: current.toUpperCase(), kind: 'interactive', startedAt: 2000, status: 'idle', statusUpdatedAt: 5000 },
    303: { sessionId: nested, kind: 'print', startedAt: 3000 },
    404: { sessionId: nested, kind: 'interactive', startedAt: 4000 },
    505: '{not json',
    606: { pid: 999, sessionId: nested },
  });
  const env = (id) => `HOME=/Users/x CMUX_WORKSPACE_ID=W CMUX_SURFACE_ID=${id} TERM=xterm`;
  const run = fakeRun({
    101: { command: '/opt/homebrew/bin/claude --session-id x', env: env(surface) },
    202: { command: '/opt/homebrew/bin/claude', env: env(surface.toLowerCase()) },
    303: { command: 'claude -p hi', env: env(surface) },
    // A pid reused by another program after Claude Code exited.
    404: { command: '/bin/zsh', env: env(surface) },
  });
  const processes = new ClaudeProcesses({ claudeHome, run, platform: 'darwin' });
  assert.deepEqual(await processes.binding(surface), { kind: 'claude', checkpoint_id: current, execution_location: 'local', idle_since: 5000 });
  assert.equal((await processes.binding(surface.toLowerCase()))?.checkpoint_id, current);
  assert.equal(await processes.binding(other), null);
  assert.equal(await processes.binding('%0'), null, 'not a cmux terminal id');
  assert.equal(run.calls, 2, 'one ps for commands and one for environments, then cached');

  // A later /clear rewrites the file; the next read after the short cache picks it up without asking ps again.
  await writeFile(join(claudeHome, 'sessions', '202.json'), JSON.stringify({ pid: 202, sessionId: nested, kind: 'interactive', startedAt: 2000, status: 'busy', statusUpdatedAt: 6000 }));
  processes.list.at -= 10_000;
  assert.deepEqual(await processes.binding(surface), { kind: 'claude', checkpoint_id: nested, execution_location: 'local' }, 'busy: no idle time');
  assert.equal(run.calls, 2);

  assert.equal(await new ClaudeProcesses({ claudeHome, run, platform: 'win32' }).binding(surface), null);
  assert.equal(await new ClaudeProcesses({ claudeHome: join(claudeHome, 'missing'), run, platform: 'darwin' }).binding(surface), null);
});

test('a failed ps is asked again instead of remembered as no terminal', async (t) => {
  const claudeHome = await home(t, { 101: { sessionId: current, kind: 'interactive', startedAt: 1 } });
  let broken = true;
  const run = async (file, args) => {
    if (broken) throw Object.assign(new Error('timeout'), { stdout: '' });
    return { stdout: `101 claude${args[0] === 'eww' ? ` CMUX_SURFACE_ID=${surface}` : ''}\n` };
  };
  const processes = new ClaudeProcesses({ claudeHome, run, platform: 'darwin' });
  assert.equal(await processes.binding(surface), null);
  broken = false; processes.list.at -= 10_000;
  assert.equal((await processes.binding(surface))?.checkpoint_id, current);
});

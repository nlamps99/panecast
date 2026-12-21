import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_TTL_MS = 3_000;
const PROCESS_TTL_MS = 3_000;

/**
 * Which interactive Codex CLI thread runs in a cmux or tmux terminal right
 * now, when cmux holds no resume binding for it (for instance a shared
 * window's Codex terminal, started directly without cmux's wrapper).
 * Read-only: matches `codex` TUI processes (excluding `app-server`) by the
 * terminal environment variables cmux or tmux gave them, then reads the
 * thread lock Codex holds open (`~/.codex/thread-writer-locks/<id>.lock`) or
 * a `resume <id>` argument on its command line.
 */
export class CodexProcesses {
  constructor(run = exec) {
    this.run = run;
    this.list = null;
    this.processes = new Map();
  }

  async binding(workspaceId, surfaceId) {
    if (!['darwin', 'linux'].includes(process.platform) || !surfaceId) return null;
    for (const pid of await this.candidates()) {
      const found = await this.inspect(pid);
      if (!found || found.appServer) continue;
      if (!found.surfaceIds.some((candidate) => same(candidate, surfaceId))) continue;
      if (workspaceId && found.workspaceIds.length && !found.workspaceIds.some((candidate) => same(candidate, workspaceId))
        && found.workspaceIds.some((candidate) => sameKind(candidate, workspaceId))) continue;
      const threadId = await this.activeThread(pid) ?? found.resumeId ?? null;
      if (threadId) {
        return { kind: 'codex', checkpoint_id: threadId.toLowerCase(), execution_location: 'local' };
      }
    }
    return null;
  }

  async candidates() {
    if (this.list && Date.now() - this.list.at < LIST_TTL_MS) return this.list.pids;
    let output = '';
    try { ({ stdout: output } = await this.run('pgrep', ['-x', 'codex'], { timeout: 2000 })); } catch (error) { output = error.stdout ?? ''; }
    const pids = output.split('\n').filter((line) => /^\d+$/.test(line.trim())).map(Number);
    this.list = { at: Date.now(), pids };
    return pids;
  }

  async inspect(pid) {
    const cached = this.processes.get(pid);
    if (cached && Date.now() - cached.at < PROCESS_TTL_MS) return cached.value;
    let value = null;
    try {
      const { stdout: command } = await this.run('ps', ['ww', '-p', String(pid), '-o', 'command='], { timeout: 1500 });
      const prefix = command.trim();
      if (/(?:^|\s)app-server(?:\s|$)/.test(prefix)) {
        value = { appServer: true, surfaceIds: [], workspaceIds: [] };
      } else {
        const { stdout: environment } = await this.run('ps', ['eww', '-p', String(pid), '-o', 'command='], { timeout: 1500, maxBuffer: 512 * 1024 });
        const full = environment.trimStart();
        const variables = full.startsWith(prefix) ? full.slice(prefix.length) : '';
        const field = (name) => new RegExp(`(?:^|\\s)${name}=([^\\s]*)`).exec(variables)?.[1];
        const surfaceIds = [field('CMUX_TUI_TERMINAL_ID'), field('CMUX_SURFACE_ID'), field('TMUX_PANE')].filter(Boolean);
        const workspaceIds = [field('CMUX_TUI_WORKSPACE_ID'), field('CMUX_WORKSPACE_ID')].filter(Boolean);
        const resumeArg = /(?:^|\s)resume\s+([0-9a-f-]{36})(?:\s|$)/i.exec(prefix)?.[1];
        value = {
          appServer: false,
          surfaceIds,
          workspaceIds,
          resumeId: UUID.test(resumeArg ?? '') ? resumeArg : undefined,
        };
      }
    } catch { /* The process may have exited. */ }
    this.processes.set(pid, { at: Date.now(), value });
    for (const [key, entry] of this.processes) if (Date.now() - entry.at > PROCESS_TTL_MS * 10) this.processes.delete(key);
    return value;
  }

  /** The thread writer lock this Codex TUI process currently holds open (`/new` rotates it). */
  async activeThread(pid) {
    let output = '';
    try { ({ stdout: output } = await this.run('lsof', ['-nP', '-Fn', '-p', String(pid)], { timeout: 2000, maxBuffer: 4 * 1024 * 1024 })); }
    catch (error) { output = error.stdout ?? ''; }
    for (const line of output.split('\n')) {
      const match = /^n.*\/thread-writer-locks\/([0-9a-f-]{36})\.lock$/i.exec(line);
      if (match && UUID.test(match[1])) return match[1];
    }
    return null;
  }
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const sameKind = (a, b) => Boolean(a && b && a.startsWith('ws_') === b.startsWith('ws_'));

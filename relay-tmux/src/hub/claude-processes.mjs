import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SURFACE_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|term_[0-9a-f]{8,64}|%\d+)$/i;
/** Session files are read again after this; /clear and /resume change them. */
const LIST_TTL_MS = 2000;

/**
 * Which Claude Code session runs in a cmux terminal right now, from the
 * program itself. Each interactive Claude Code keeps its current session in
 * <claude home>/sessions/<pid>.json and updates it on /clear and /resume.
 * cmux's resume binding records the session only through its hooks, and
 * can keep naming an older session after the terminal moved on, which made
 * the history and chat show another conversation. Read-only: the terminal
 * comes from the process's CMUX_SURFACE_ID, which cmux sets in every
 * terminal and which does not change while the process runs.
 */
export class ClaudeProcesses {
  constructor(options = {}) {
    this.home = options.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
    this.run = options.run ?? exec;
    this.platform = options.platform ?? process.platform;
    this.list = null; this.refreshing = null;
    /** pid -> { started, surfaceId } (surfaceId null: not a Claude process in a cmux terminal). */
    this.processes = new Map();
  }

  /** The newest interactive Claude Code session in this terminal, or null. */
  async binding(surfaceId) {
    // Classic cmux names terminals by UUID (CMUX_SURFACE_ID), cmux 2.0 by term_<hex> (CMUX_TUI_TERMINAL_ID), tmux by %N (TMUX_PANE).
    if (!['darwin', 'linux'].includes(this.platform) || !SURFACE_ID.test(surfaceId ?? '')) return null;
    let best = null;
    for (const entry of await this.sessions()) {
      if (!same(entry.surfaceId, surfaceId)) continue;
      if (!best || entry.started > best.started) best = entry;
    }
    if (!best) return null;
    // idle_since: when Claude Code last went idle, if it is idle now.
    return { kind: 'claude', checkpoint_id: best.sessionId.toLowerCase(), execution_location: 'local', ...(best.idleSince ? { idle_since: best.idleSince } : {}) };
  }

  async sessions() {
    if (this.list && Date.now() - this.list.at < LIST_TTL_MS) return this.list.entries;
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async refresh() {
    const folder = join(this.home, 'sessions');
    let names = [];
    try { names = (await readdir(folder)).filter((name) => /^\d+\.json$/.test(name)); } catch { /* No Claude Code here, or an older one. */ }
    const found = [];
    for (const name of names) {
      let value; try { value = JSON.parse(await readFile(join(folder, name), 'utf8')); } catch { continue; }
      const pid = Number(name.slice(0, -5));
      if (value?.pid !== pid || !UUID.test(value.sessionId ?? '') || (value.kind && value.kind !== 'interactive')) continue;
      const idleSince = value.status === 'idle' && Number.isFinite(value.statusUpdatedAt) ? value.statusUpdatedAt : null;
      found.push({ pid, sessionId: value.sessionId, started: Number(value.startedAt) || 0, idleSince });
    }
    await this.inspect(found);
    const entries = [];
    for (const entry of found) {
      const known = this.processes.get(entry.pid);
      if (known?.surfaceId) entries.push({ ...entry, surfaceId: known.surfaceId });
    }
    // Processes that are gone leave nothing behind.
    const alive = new Set(found.map((entry) => entry.pid));
    for (const pid of this.processes.keys()) if (!alive.has(pid)) this.processes.delete(pid);
    this.list = { at: Date.now(), entries };
    return entries;
  }

  /** The terminal of each process not seen before, two `ps` calls for all of them. */
  async inspect(found) {
    const fresh = found.filter((entry) => this.processes.get(entry.pid)?.started !== entry.started);
    if (!fresh.length) return;
    const pids = fresh.map((entry) => entry.pid).join(',');
    const lines = async (args) => {
      let stdout = '';
      // ps exits 1 when some of the processes have exited; the rest still print.
      try { ({ stdout } = await this.run('ps', [...args, '-p', pids, '-o', 'pid=,command='], { timeout: 3000, maxBuffer: 16 * 1024 * 1024 })); }
      catch (error) { stdout = error.stdout ?? ''; }
      const result = new Map();
      for (const line of stdout.split('\n')) {
        const match = /^\s*(\d+)\s(.*)$/.exec(line);
        if (match) result.set(Number(match[1]), match[2]);
      }
      return result;
    };
    const [commands, environments] = await Promise.all([lines(['ww']), lines(['eww'])]);
    // ps itself failed: ask again next time rather than remember nothing found.
    if (!commands.size && !environments.size) return;
    for (const entry of fresh) {
      const command = commands.get(entry.pid)?.trim() ?? '', full = environments.get(entry.pid)?.trimStart() ?? '';
      // A reused pid whose session file was left behind is not Claude Code.
      const variables = command && /claude/i.test(command) && full.startsWith(command) ? full.slice(command.length) : '';
      const surfaceId = /(?:^|\s)CMUX_TUI_TERMINAL_ID=(term_[0-9A-Fa-f]{8,64})(?:\s|$)/.exec(variables)?.[1]
        ?? /(?:^|\s)CMUX_SURFACE_ID=([0-9A-Fa-f-]{36}|term_[0-9A-Fa-f]{8,64})(?:\s|$)/.exec(variables)?.[1]
        ?? /(?:^|\s)TMUX_PANE=(%\d+)(?:\s|$)/.exec(variables)?.[1]
        ?? null;
      this.processes.set(entry.pid, { started: entry.started, surfaceId });
    }
  }
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeJSON } from '../push.mjs';
import { SourceRegistry } from './registry.mjs';
import { HubSession } from './session.mjs';
import { localConversationSource } from './terminal-conversation.mjs';
import { sharesDirectory, sharesFile, shareTerminals } from './share-binding.mjs';
import { agentBinary, agentCommand, taskEventsDirectory, taskWindowSettings } from './share-tasks.mjs';

export { sharesDirectory, sharesFile, shareTerminals };

const exec = promisify(execFile);
const KEY_PREFIX = 'pcs1.';
/** Terminals a share may hold at once, the first window included. Each runs its own Claude on the owner's account. */
export const SHARE_MAX_TERMINALS = 5;
/** Tools the shared Claude may use. Bash runs inside Claude Code's OS sandbox. */
export const SHARE_TOOLS = 'Bash,Read,Edit,Write,Glob,Grep,NotebookEdit,WebSearch,TodoWrite,AskUserQuestion';
/**
 * Hosts an open-network share reaches without asking: code, packages and
 * models. Claude Code refuses `*` in the sandbox allowlist, so any other host
 * asks once per window ("Do you want to allow this connection?").
 */
export const OPEN_NETWORK_DOMAINS = ['github.com', '*.github.com', '*.githubusercontent.com', 'pypi.org', '*.pythonhosted.org',
  'registry.npmjs.org', '*.npmjs.org', 'registry.npmmirror.com', '*.npmmirror.com', 'pypi.tuna.tsinghua.edu.cn', 'mirrors.aliyun.com',
  'huggingface.co', '*.huggingface.co', '*.hf.co', 'arxiv.org', '*.arxiv.org'];
/** Services on this computer stay out of reach even when a guest approves a host. */
export const LOOPBACK_DOMAINS = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'];
/**
 * The one Claude model a shared window runs. Guests spend the owner's plan,
 * and Fable spends it fastest. The window starts on Opus; /model and
 * subagents keep to it (availableModels, which Claude Code also takes from
 * --settings, and CLAUDE_CODE_SUBAGENT_MODEL); and the owner's 空杯
 * (~/.local/bin/claudechat, pinned to Fable) runs on CLAUDECHAT_FORCE_MODEL.
 */
export const SHARE_MODEL = 'opus';
const MODEL_ENVIRONMENT = [`CLAUDECHAT_FORCE_MODEL=${SHARE_MODEL}`, `CLAUDE_CODE_SUBAGENT_MODEL=${SHARE_MODEL}`];
/** `settings` that allow only the share's model. */
export const withShareModel = (settings) => ({ ...settings, availableModels: [SHARE_MODEL] });


/** The one string a guest pastes: where the window's computer is and the guest's own credential. */
export function encodeShareKey({ serverUrl, relayId, deviceId, token, name }) {
  return KEY_PREFIX + Buffer.from(JSON.stringify({ v: 1, s: serverUrl, r: relayId, d: deviceId, t: token, n: name })).toString('base64url');
}

export function decodeShareKey(text) {
  const value = String(text ?? '').trim();
  if (!value.startsWith(KEY_PREFIX)) return null;
  try {
    const key = JSON.parse(Buffer.from(value.slice(KEY_PREFIX.length), 'base64url').toString('utf8'));
    if (key.v !== 1 || ![key.s, key.r, key.d, key.t].every((part) => typeof part === 'string' && part)) return null;
    return { serverUrl: key.s, relayId: key.r, deviceId: key.d, token: key.t, name: typeof key.n === 'string' ? key.n : '' };
  } catch { return null; }
}

/**
 * Shared windows and the guests of each, in one owner-only file. The running
 * hub reads it for every guest request, so the CLI changes it without IPC.
 */
export class ShareStore {
  constructor(path) { this.path = path; this.cache = null; this.cachedAt = 0; }

  async read() {
    let text;
    try { text = await readFile(this.path, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const value = JSON.parse(text);
    if (value?.version !== 1 || !Array.isArray(value.shares)) throw new Error('分享记录文件格式无效');
    return value.shares;
  }

  async write(shares) { await writeJSON(this.path, { version: 1, shares }); this.cache = null; }

  /**
   * Changes one share in the file as it is now, for the hub (terminals a
   * guest added or closed). Changes made here run one at a time; the CLI
   * writes rarely and only on the owner's command.
   */
  update(shareId, change) {
    const run = (this.updating ?? Promise.resolve()).then(async () => {
      const shares = await this.read();
      const share = shares.find((entry) => entry.id === shareId && !entry.revoked_at);
      if (!share) throw new Error('share not found');
      const result = await change(share);
      await this.write(shares);
      return result;
    });
    this.updating = run.catch(() => {});
    return run;
  }

  /** The share a guest connection may use, or null. Throws when the file cannot be read, which refuses the guest. */
  async guestShare(shareId, deviceId) {
    const find = () => this.cache.find((share) => share.id === shareId && !share.revoked_at &&
      share.guests?.some((guest) => guest.device_id === deviceId && !guest.revoked_at)) ?? null;
    const fresh = !this.cache || Date.now() - this.cachedAt > 2000;
    if (fresh) { this.cache = await this.read(); this.cachedAt = Date.now(); }
    // A key issued in the last two seconds is not in the cached copy yet.
    if (!find() && !fresh) { this.cache = await this.read(); this.cachedAt = Date.now(); }
    return find();
  }

  async find(reference) {
    const shares = await this.read();
    const matches = shares.filter((share) => share.id === reference || share.name === reference);
    if (matches.length !== 1) throw new Error(matches.length ? '有多个同名分享，请改用分享编号' : '找不到这个分享，运行 panecast share list 查看');
    return { shares, share: matches[0] };
  }
}

/** Issues and revokes guest credentials on the broker with this computer's relay token. */
export class BrokerGuests {
  constructor(broker, fetchImpl = fetch) {
    if (!broker?.url || !broker.relay_id || !broker.relay_token) throw new Error('分享窗口需要中转服务器。请先运行 panecast setup 配置 broker。');
    const url = new URL(broker.url);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('中转服务器地址必须使用 HTTPS');
    Object.assign(this, { broker, fetch: fetchImpl });
  }

  async request(method, path, body) {
    const url = new URL(this.broker.url);
    url.pathname = url.pathname.replace(/\/$/, '') + path;
    url.searchParams.set('relay_id', this.broker.relay_id);
    const response = await this.fetch(url, { method, headers: { authorization: `Bearer ${this.broker.relay_token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
    if (response.status === 404 && path === '/v1/relay/guests') throw new Error('中转服务器还不支持窗口分享，请先升级 broker');
    return response;
  }

  async create(shareId, name) {
    const response = await this.request('POST', '/v1/relay/guests', { share_id: shareId, name });
    if (response.status === 409) throw new Error('这台电脑的分享密钥已达上限，请先撤销不用的密钥');
    if (response.status === 401) throw new Error('中转服务器拒绝了这台电脑的凭据');
    if (response.status !== 201) throw new Error(`中转服务器没有发放密钥（${response.status}）`);
    const result = await response.json();
    if (typeof result.device_id !== 'string' || typeof result.token !== 'string') throw new Error('中转服务器返回的密钥无效');
    return { deviceId: result.device_id, token: result.token };
  }

  async revoke(deviceId) {
    const response = await this.request('DELETE', `/v1/relay/guests/${encodeURIComponent(deviceId)}`);
    if (response.status !== 204 && response.status !== 404) throw new Error(`中转服务器没有撤销密钥（${response.status}）`);
  }

  async list() {
    const response = await this.request('GET', '/v1/relay/guests');
    if (response.status !== 200) throw new Error(`无法读取中转服务器上的密钥（${response.status}）`);
    return (await response.json()).guests ?? [];
  }
}

/**
 * Refuses a prompt that starts with a half-width !. Claude would send it to
 * the model as text, but a refused prompt never reaches the prompt history,
 * and a ! entry recalled from history (up arrow) starts shell mode, which runs
 * commands outside the sandbox. With this hook a guest may delete and edit
 * text freely (see guest-session.mjs).
 */
export const PROMPT_HOOK = `/usr/bin/grep -Eq '"prompt"[[:space:]]*:[[:space:]]*"!' && { echo '分享窗口不能发送以半角 ! 开头的消息，请改用全角 ！' >&2; exit 2; }; exit 0`;

/** `settings` with the prompt hook, everything else kept. */
export function withPromptHook(settings) {
  return { ...settings, hooks: { ...settings.hooks, UserPromptSubmit: [{ hooks: [{ type: 'command', command: PROMPT_HOOK }] }] } };
}

/**
 * Claude Code settings for a shared window: the OS sandbox confines Bash to the directory.
 * `openNetwork`: common hosts allowed, any other host asks the guest once, this computer's own services refused.
 */
export function shareSettings(directory, { allowDomains = [], allowRead = [], openNetwork = false } = {}) {
  return withShareModel(withPromptHook({
    // A suggestion accepted with a key could put a ! command into the prompt.
    promptSuggestionEnabled: false,
    permissions: {
      disableBypassPermissionsMode: 'disable',
      // Files the owner's own tools may later run: git hooks, editor tasks, Claude and MCP configuration.
      deny: ['Edit(**/.git/**)', 'Edit(**/.claude/**)', 'Edit(**/.mcp.json)', 'Edit(**/.vscode/**)'],
    },
    sandbox: {
      enabled: true,
      allowUnsandboxedCommands: false,
      failIfUnavailable: true,
      filesystem: { denyRead: ['~/'], allowRead: [directory, ...allowRead] },
      network: openNetwork
        ? { strictAllowlist: false, allowedDomains: [...new Set([...OPEN_NETWORK_DOMAINS, ...allowDomains])], deniedDomains: LOOPBACK_DOMAINS }
        : { strictAllowlist: true, allowedDomains: allowDomains },
    },
  }));
}

const quote = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";

/**
 * What a confined share's Claude keeps of the terminal's environment. The
 * login shell that starts it reads the owner's ~/.zprofile, which may export
 * tokens and cloud keys, and the terminal carries cmux's socket capability
 * and the owner's ssh agent: a guest could print all of it with `env`. So
 * the confined Claude starts from an empty environment with only these:
 * where home is, language, the terminal's kind, PATH, and cmux's ids for this
 * terminal (its hooks and the gateway find the window by them). Its keychain
 * login still works. A full-access share is the owner's own Claude and keeps
 * everything.
 */
export const SHARE_ENV = ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', '__CF_USER_TEXT_ENCODING',
  'TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TERMINFO', 'COLORTERM', 'GHOSTTY_RESOURCES_DIR', 'GHOSTTY_BIN_DIR', 'GHOSTTY_SHELL_FEATURES',
  'CMUX_WORKSPACE_ID', 'CMUX_SURFACE_ID', 'CMUX_PANEL_ID', 'CMUX_TAB_ID', 'CMUX_TERMINAL_LIFECYCLE_ID', 'CMUX_BUNDLE_ID'];
/** zsh words for `env -i`: each kept variable that is set, as one word (zsh does not split it and drops it when empty). */
const keptEnvironment = () => ['SHELL=/bin/zsh', ...SHARE_ENV.map((name) => `\${${name}:+${name}=\$${name}}`)];

/**
 * The shell command cmux runs in the new terminal. `exec` leaves no shell behind when Claude exits.
 * `full`: the owner's own Claude with every tool, command and setting, no sandbox and no permission prompts.
 * `web`: the confined Claude may also fetch web pages without asking (WebFetch never reaches private addresses).
 * `tasks`: the settings file holds the hooks that report each turn to the gateway (share-tasks.mjs), and
 * Claude may not stop a task to ask a question nobody is there to answer.
 */
export function shareCommand(binary, settingsPath, { full = false, web = false, sessionId = null, tasks = false } = {}) {
  // A known session id lets the gateway read the window's history from its record (share-binding.mjs).
  const session = [...(sessionId ? ['--session-id', quote(sessionId)] : []), '--model', SHARE_MODEL];
  if (full) {
    // A task window's settings file holds the model rule too (taskSettings); any other full window takes it inline.
    return ['exec', '/usr/bin/env', '-u', 'CLAUDECODE', '-u', 'CLAUDE_CODE_ENTRYPOINT', ...MODEL_ENVIRONMENT, quote(binary), ...session,
      '--dangerously-skip-permissions', '--settings', quote(tasks ? settingsPath : JSON.stringify(withShareModel({}))), ...(tasks ? ['--disallowedTools=AskUserQuestion'] : [])].join(' ');
  }
  return ['exec', '/usr/bin/env', '-i', ...keptEnvironment(), ...MODEL_ENVIRONMENT, quote(binary), ...session,
    '--restricted', '--disable-slash-commands', '--strict-mcp-config',
    '--tools', quote(web ? `${SHARE_TOOLS},WebFetch` : SHARE_TOOLS), '--settings', quote(settingsPath),
    '--permission-mode', 'acceptEdits', `--allowedTools=${web ? 'Bash,WebFetch' : 'Bash'}`].join(' ');
}

/**
 * The directory a share may expose. It must not hold the home folder or
 * Panecast's or Claude's own state, since the guest can read all of it.
 * A full-access guest can reach the whole computer anyway, so any folder will do.
 */
export async function shareDirectory(requested, name, home = homedir(), { full = false } = {}) {
  const directory = resolve(requested ?? join(home, 'Panecast-Shares', name));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const real = await realpath(directory), realHome = await realpath(home);
  if (!(await stat(real)).isDirectory()) throw new Error('分享目录不是文件夹');
  if (full) return real;
  const inside = (parent, child) => { const path = relative(parent, child); return path === '' || (!path.startsWith('..') && !isAbsolute(path)); };
  if (inside(real, realHome) || real === sep) throw new Error('分享目录不能是主目录或它的上级目录');
  for (const protectedPath of ['.ssh', '.cmuxremote', '.claude', '.config', '.aws', '.gnupg', 'Library']) {
    if (inside(join(realHome, protectedPath), real)) throw new Error('分享目录不能放在系统或凭据目录里');
  }
  return real;
}

export function validName(name) {
  const value = String(name ?? '').trim();
  if (!value || value.length > 60 || /[/\\\u0000-\u001f]/.test(value) || value.startsWith('.')) throw new Error('分享名称需要 1 到 60 个字符，不能包含斜杠或以点开头');
  return value;
}

/** Where a confined share keeps its Claude settings, outside the shared directory. */
export const shareSettingsPath = (config, share) => join(sharesDirectory(config), share.id, 'claude-settings.json');
/** A task share's Claude settings: the hooks that report its turns, and the share's model. */
const taskSettings = (config, share) => withShareModel(taskWindowSettings(taskEventsDirectory(config, share)));

/**
 * The command for another terminal in a share's workspace: the same Claude,
 * flags and settings as the share's first window, with its own session.
 * cmux runs a new terminal's command without a shell, so zsh runs it, as it
 * does for a new workspace.
 */
export async function shareTerminalCommand(config, share, sessionId) {
  const full = share.full === true, tasks = share.tasks === true, settingsPath = shareSettingsPath(config, share);
  if (!full || tasks) {
    try { await stat(settingsPath); }
    catch { throw new Error('这个分享的 Claude 设置文件不见了，请在电脑上运行 panecast share reopen 重新打开'); }
  }
  // Task shares made before the model rule get it in their next window.
  if (tasks) await writeJSON(settingsPath, taskSettings(config, share));
  return `/bin/zsh -lc ${quote(shareCommand(await claudeBinary(), settingsPath, { full, web: share.network === 'open', sessionId, tasks }))}`;
}

/** Agents besides Claude that a full-access share can hold a terminal of. Neither has a sandbox for a confined share. */
export const SHARE_EXTRA_AGENTS = { codex: 'Codex', agy: 'Antigravity（agy）' };
const MODEL_NAME = /^[\w.:/-]{1,80}$/;

/** The agents a guest may pick for a new terminal: Claude always, Codex and agy in a full-access share. */
export const guestTerminalAgents = (share) => share.full === true ? ['claude', 'codex', 'agy'] : ['claude'];

/**
 * The command and terminal record for one more terminal of a share. `agent`
 * is claude (the share's own Claude, with its own session), codex or agy;
 * `model` is the Codex or agy model, as `agy models` lists it.
 */
export async function shareAgentTerminal(config, share, { agent = 'claude', model = null } = {}) {
  if (agent !== 'claude' && !SHARE_EXTRA_AGENTS[agent]) throw new Error('--agent 需要 claude、codex 或 agy');
  if (agent !== 'claude' && share.full !== true) throw new Error('Codex 和 agy 没有分享用的沙箱，只能加到完整权限分享（create --full）里');
  if (model !== null && (agent === 'claude' || !MODEL_NAME.test(model))) throw new Error(agent === 'claude' ? 'Claude 终端跟分享的第一个窗口用同样的设置，不能单独指定模型' : '模型名称无效');
  if (agent === 'claude') {
    const sessionId = randomUUID();
    return { command: await shareTerminalCommand(config, share, sessionId), record: { session_id: sessionId } };
  }
  const command = `/bin/zsh -lc ${quote(agentCommand(agent, { binary: await agentBinary(agent), directory: share.directory, model }))}`;
  return { command, record: { agent, ...(model ? { model } : {}) } };
}

/**
 * Opens one more terminal in the share's workspace and lists it with the
 * share, as a guest's new terminal is, so guests see and use it too. `agent`
 * is claude (the share's own Claude, with its own session), codex or agy;
 * `model` is the Codex or agy model, as `agy models` lists it.
 */
export async function addShareTerminal(config, store, share, { agent = 'claude', model = null } = {}) {
  const { command, record } = await shareAgentTerminal(config, share, { agent, model });
  const registry = new SourceRegistry(config.sources ?? []);
  const session = new HubSession(registry, config, () => {}, () => {}, () => {});
  try {
    const client = session.client(share.source_id);
    let surfaces;
    try { ({ surfaces = [] } = await client.call('surface.list', { workspace_id: share.workspace_id })); }
    catch { throw new Error('找不到这个分享的工作区，请先运行 panecast share reopen 重新打开'); }
    const open = new Set(surfaces.map((surface) => surface.id));
    const live = shareTerminals(share).filter((terminal) => open.has(terminal.surface_id));
    if (!live.length) throw new Error('这个分享的工作区里已经没有它的终端了，请先运行 panecast share reopen 重新打开');
    if (live.length >= SHARE_MAX_TERMINALS) throw new Error(`分享窗口最多 ${SHARE_MAX_TERMINALS} 个终端，请先关掉不用的`);
    // Never focus: the owner keeps what they are looking at in cmux.
    const created = await client.call('surface.create', { workspace_id: share.workspace_id, type: 'terminal', cwd: share.directory, initial_command: command, focus: false });
    const surfaceId = created?.surface_id ?? created?.id;
    if (typeof surfaceId !== 'string' || !surfaceId) throw new Error('电脑没有返回新终端');
    try {
      await store.update(share.id, (entry) => {
        if (entry.workspace_id !== share.workspace_id) throw new Error('the share moved to another workspace');
        entry.terminals = [...shareTerminals(entry), { surface_id: surfaceId, ...record, created_at: new Date().toISOString() }];
      });
    } catch {
      // A terminal the share does not list would be the owner's: close it rather than leave it.
      await client.call('surface.close', { workspace_id: share.workspace_id, surface_id: surfaceId }).catch(() => {});
      throw new Error('新终端没能加入分享，已经关掉');
    }
    return { surfaceId };
  } finally { session.dispose(); registry.close(); }
}

/**
 * Lists terminals already open in a full-access share's workspace with the
 * share, so its guests see and use them. A terminal the owner opens there in
 * cmux stays the owner's until then. `wanted`: terminals by id or ref
 * (surface:12); none takes every terminal there the share does not list.
 * Owner's choice, so the guests' limit of SHARE_MAX_TERMINALS does not apply.
 * Returns the cmux surfaces added.
 */
export async function adoptShareTerminals(config, store, share, wanted = []) {
  // A confined share's guests are kept to its sandboxed Claude; another terminal there may be a plain shell.
  if (share.full !== true) throw new Error('只有完整权限分享（create --full）能加入电脑上已经开着的终端');
  const registry = new SourceRegistry(config.sources ?? []);
  const session = new HubSession(registry, config, () => {}, () => {}, () => {});
  try {
    let surfaces;
    try { ({ surfaces = [] } = await session.client(share.source_id).call('surface.list', { workspace_id: share.workspace_id })); }
    catch { throw new Error('找不到这个分享的工作区，请先运行 panecast share reopen 重新打开'); }
    const terminals = surfaces.filter((surface) => typeof surface.id === 'string' && (surface.type ?? 'terminal') === 'terminal');
    const listed = new Set(shareTerminals(share).map((terminal) => terminal.surface_id.toLowerCase()));
    const chosen = [];
    for (const name of wanted) {
      const found = terminals.find((surface) => surface.id.toLowerCase() === name.toLowerCase() || surface.ref === name);
      if (!found) throw new Error(`「${shareTitle(share)}」工作区里没有终端 ${name}`);
      if (!chosen.includes(found)) chosen.push(found);
    }
    const added = (wanted.length ? chosen : terminals).filter((surface) => !listed.has(surface.id.toLowerCase()));
    if (!added.length) return [];
    const open = new Set(terminals.map((surface) => surface.id));
    await store.update(share.id, (entry) => {
      if (entry.workspace_id !== share.workspace_id) throw new Error('这个分享刚换了工作区，请再运行一次');
      // Terminals closed in cmux meanwhile leave the record too.
      const kept = shareTerminals(entry).filter((terminal) => open.has(terminal.surface_id));
      const have = new Set(kept.map((terminal) => terminal.surface_id));
      const now = new Date().toISOString();
      entry.terminals = [...kept, ...added.filter((surface) => !have.has(surface.id)).map((surface) => ({ surface_id: surface.id, adopted: true, created_at: now }))];
      // The first window's fields follow a terminal that is still open, for gateways that read only those.
      if (!open.has(entry.surface_id)) Object.assign(entry, { surface_id: entry.terminals[0].surface_id, session_id: entry.terminals[0].session_id ?? null });
    });
    return added;
  } finally { session.dispose(); registry.close(); }
}

async function claudeBinary() {
  if (process.env.PANECAST_CLAUDE_BIN) return process.env.PANECAST_CLAUDE_BIN;
  const PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin')].filter(Boolean).join(':');
  const { stdout } = await exec('/usr/bin/which', ['claude'], { env: { ...process.env, PATH } }).catch(() => ({ stdout: '' }));
  if (!stdout.trim()) throw new Error('找不到 claude 命令，请先安装 Claude Code');
  return stdout.trim();
}

/** Opens a visible cmux workspace in the directory and starts the shared Claude in it. */
export async function openShareWindow(config, { name, directory, settingsPath, sourceId, full = false, web = false, sessionId = null, tasks = false }) {
  const registry = new SourceRegistry(config.sources ?? []);
  const session = new HubSession(registry, config, () => {}, () => {}, () => {});
  try {
    const source = sourceId ? registry.get(sourceId) : [...registry.sources.values()].find((s) => s.config.type === 'cmux' && localConversationSource(s.config.url));
    if (!source || source.config.type !== 'cmux' || !localConversationSource(source.config.url)) throw new Error('需要本机的 cmux 来源，请先打开 cmux 并运行 panecast restart');
    const client = session.client(source.config.id);
    const command = shareCommand(await claudeBinary(), settingsPath, { full, web, sessionId, tasks });
    const created = await client.call('workspace.create', { title: shareTitle({ name, full, tasks }), cwd: directory, initial_command: command, focus: false });
    const workspaceId = created.workspace_id ?? created.workspace?.id;
    if (!workspaceId) throw new Error('cmux 没有返回新工作区');
    let surfaceId = created.surface_id;
    if (!surfaceId) surfaceId = ((await client.call('surface.list', { workspace_id: workspaceId })).surfaces ?? []).find((s) => s.type === 'terminal')?.id;
    if (!surfaceId) throw new Error('工作区已创建，但没有找到终端');
    return { sourceId: source.config.id, workspaceId, surfaceId };
  } finally { session.dispose(); registry.close(); }
}

export const shareTitle = ({ name, full, tasks }) => `${tasks ? '任务接口' : full ? '完整权限分享' : '分享'} · ${name}`;

/** The address programs send a task share's tasks to, on the broker the key names. */
export function taskEndpoint(config) { return `${String(config.broker?.url ?? '').replace(/\/$/, '')}/v1/tasks`; }

function printTaskUsage(config) {
  const url = taskEndpoint(config);
  console.log('任务接口：把上面的密钥当作 Bearer 令牌。');
  console.log(`  提交任务并等结果（最多等 300 秒）：\n    curl -s '${url}?wait=300' -H "Authorization: Bearer $PANECAST_KEY" -H 'content-type: application/json' -d '{"text":"任务内容","attachments":[{"name":"图.png","data_base64":"..."}]}'`);
  console.log(`  查询任务：curl -s '${url}/任务编号?wait=60' -H "Authorization: Bearer $PANECAST_KEY"`);
  console.log(`  最近的任务：curl -s '${url}' -H "Authorization: Bearer $PANECAST_KEY"；取消：POST ${url}/任务编号/cancel`);
}

/** Closes the cmux workspace a share used before. */
async function closeShareWindow(config, { sourceId, workspaceId }) {
  const registry = new SourceRegistry(config.sources ?? []);
  const session = new HubSession(registry, config, () => {}, () => {}, () => {});
  try { await session.client(sourceId).call('workspace.close', { workspace_id: workspaceId }); }
  finally { session.dispose(); registry.close(); }
}

const newId = () => `s${randomBytes(6).toString('hex')}`;
const flagValues = (args, name) => args.flatMap((arg, index) => arg === name && args[index + 1] ? [args[index + 1]] : []);
const flag = (args, name) => flagValues(args, name).at(-1);

async function issueKey(config, store, shares, share, label) {
  const guests = new BrokerGuests(config.broker);
  const issued = await guests.create(share.id, share.name);
  share.guests.push({ device_id: issued.deviceId, label, created_at: new Date().toISOString(), revoked_at: null });
  try { await store.write(shares); }
  catch (error) { await guests.revoke(issued.deviceId).catch(() => {}); throw error; }
  return encodeShareKey({ serverUrl: config.broker.url, relayId: config.broker.relay_id, deviceId: issued.deviceId, token: issued.token, name: share.name });
}

function printKey(key, label) {
  console.log(`\n${label ? `给「${label}」的` : ''}分享密钥（只显示这一次，请直接发给对方）：\n\n${key}\n`);
  console.log('对方在 Panecast 里选「添加电脑」，粘贴这个密钥即可连接这一个窗口。');
}

export async function shareCLI(args, configPath) {
  let config;
  try { config = JSON.parse(await readFile(configPath, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('尚未配置。请先运行 panecast setup。'); throw error; }
  const store = new ShareStore(sharesFile(config));
  const action = args[0] ?? 'list';
  if (action === 'create') {
    const name = validName(args[1]);
    const shares = await store.read();
    if (shares.some((share) => share.name === name && !share.revoked_at)) throw new Error('已有同名的分享，请换一个名称');
    const full = args.includes('--full'), web = !full && args.includes('--net'), tasks = args.includes('--tasks');
    if (tasks && !full) throw new Error('任务接口目前只用于完整权限分享，请加上 --full');
    // Fail before opening a window when the broker cannot issue keys.
    await new BrokerGuests(config.broker).list();
    const directory = await shareDirectory(flag(args, '--dir'), name, homedir(), { full });
    const id = newId();
    const settingsPath = join(sharesDirectory(config), id, 'claude-settings.json');
    if (!full) await writeJSON(settingsPath, shareSettings(directory, { allowDomains: flagValues(args, '--allow-domain'), allowRead: flagValues(args, '--allow-read').map((path) => resolve(path)), openNetwork: web }));
    if (tasks) await writeJSON(settingsPath, taskSettings(config, { id }));
    const sessionId = randomUUID();
    const target = await openShareWindow(config, { name, directory, settingsPath, sourceId: flag(args, '--source'), full, web, sessionId, tasks });
    const createdAt = new Date().toISOString();
    const share = { id, name, directory, source_id: target.sourceId, workspace_id: target.workspaceId, surface_id: target.surfaceId, session_id: sessionId,
      terminals: [{ surface_id: target.surfaceId, session_id: sessionId, created_at: createdAt }], created_at: createdAt, revoked_at: null, prompt_hook: !full, ...(full ? { full: true } : {}), ...(web ? { network: 'open' } : {}), ...(tasks ? { tasks: true } : {}), guests: [] };
    shares.push(share);
    await store.write(shares);
    console.log(`已在 cmux 打开工作区「${shareTitle({ name, full, tasks })}」，目录：${directory}`);
    if (full) console.log('完整权限：没有沙箱，不需要确认权限，按键和文字原样送达。拿到密钥的人等于坐在这台电脑前，能读写所有文件、运行任何命令。');
    if (web) console.log('联网：文件仍只能读写这个目录；GitHub、PyPI、npm 等常用站点直接可用，其他网站第一次访问时在窗口里确认一次，这台电脑上的本机服务访问不到。');
    if (tasks) console.log('任务接口：程序用这个密钥提交的任务会排队，一个一个送进这个窗口；Claude 回答完，最后的回复就是结果。');
    console.log('第一次使用时，请在这个窗口里确认「信任这个文件夹」。');
    printKey(await issueKey(config, store, shares, share, flag(args, '--guest') ?? ''), flag(args, '--guest'));
    if (tasks) printTaskUsage(config);
    return;
  }
  if (action === 'key') {
    const { shares, share } = await store.find(args[1]);
    if (share.revoked_at) throw new Error('这个分享已停止');
    const label = flag(args, '--guest') ?? '';
    printKey(await issueKey(config, store, shares, share, label), label);
    if (share.tasks === true) printTaskUsage(config);
    return;
  }
  if (action === 'reopen') {
    const { shares, share } = await store.find(args[1]);
    if (share.revoked_at) throw new Error('这个分享已停止');
    // Same sandbox and network choices; the prompt hook and the model rule added for windows made before them.
    const full = share.full === true;
    const settingsPath = shareSettingsPath(config, share);
    if (!full) await writeJSON(settingsPath, withShareModel(withPromptHook(JSON.parse(await readFile(settingsPath, 'utf8')))));
    if (share.tasks === true) await writeJSON(settingsPath, taskSettings(config, share));
    // A fresh conversation, as before; its new session id replaces the old one.
    const sessionId = randomUUID();
    const target = await openShareWindow(config, { name: share.name, directory: share.directory, settingsPath, sourceId: share.source_id, full, web: share.network === 'open', sessionId, tasks: share.tasks === true });
    const previous = { sourceId: share.source_id, workspaceId: share.workspace_id };
    // Terminals guests added went with the old workspace.
    Object.assign(share, { source_id: target.sourceId, workspace_id: target.workspaceId, surface_id: target.surfaceId, session_id: sessionId, prompt_hook: !full,
      terminals: [{ surface_id: target.surfaceId, session_id: sessionId, created_at: new Date().toISOString() }] });
    // Codex and agy task windows went with the old workspace; their next task opens new ones.
    delete share.task_windows;
    await store.write(shares);
    const closed = await closeShareWindow(config, previous).then(() => true, () => false);
    console.log(`已为「${share.name}」打开新窗口，访客的密钥不变，连接后就是新窗口。${closed ? '旧窗口已关闭。' : '旧窗口没能关闭，可以在 cmux 里自己关掉。'}`);
    return;
  }
  if (action === 'add') {
    const { share } = await store.find(args[1]);
    if (share.revoked_at) throw new Error('这个分享已停止');
    const wanted = flagValues(args, '--surface');
    if (wanted.length || args.includes('--existing')) {
      if (flag(args, '--agent') !== undefined || flag(args, '--model') !== undefined) throw new Error('--existing 和 --surface 加入已经开着的终端，不能同时用 --agent 或 --model');
      const added = await adoptShareTerminals(config, store, share, wanted);
      if (!added.length) { console.log(`「${shareTitle(share)}」工作区里的终端都已经在分享里了。`); return; }
      console.log(`已把 ${added.length} 个终端加入「${shareTitle(share)}」：${added.map((surface) => surface.title || surface.ref || surface.id).join('、')}`);
      console.log('访客在 Panecast 里也能看到和操作它们。在 cmux 里关掉后它们就不再属于这个分享。');
      const total = shareTerminals((await store.find(share.id)).share).length;
      if (total >= SHARE_MAX_TERMINALS) console.log(`分享里现在有 ${total} 个终端，访客不能再新建（上限 ${SHARE_MAX_TERMINALS} 个）。`);
      return;
    }
    const given = flag(args, '--agent') ?? 'claude';
    const agent = /^anti/i.test(given) ? 'agy' : given.toLowerCase();
    const model = flag(args, '--model') ?? null;
    await addShareTerminal(config, store, share, { agent, model });
    const label = SHARE_EXTRA_AGENTS[agent] ?? 'Claude';
    console.log(`已在「${shareTitle(share)}」工作区加了一个 ${label} 终端${model ? `（模型 ${model}）` : ''}，目录：${share.directory}`);
    console.log('访客在 Panecast 里也能看到和操作它。在 cmux 里关掉后它就不再属于这个分享；reopen 也不会重开它。');
    return;
  }
  if (action === 'lock' || action === 'unlock') {
    const { share } = await store.find(args[1]);
    if (share.revoked_at) throw new Error('这个分享已停止');
    // Read again for the write: the hub may have recorded a guest's terminal meanwhile.
    await store.update(share.id, (entry) => { if (action === 'lock') entry.terminals_locked = true; else delete entry.terminals_locked; });
    console.log(action === 'lock' ? `「${share.name}」的访客不能再新建终端，现有的终端照常使用。你仍然可以用 share add 加。` : `「${share.name}」的访客可以新建终端了（最多 ${SHARE_MAX_TERMINALS} 个）。`);
    return;
  }
  if (action === 'list') {
    const shares = await store.read();
    if (!shares.length) { console.log('还没有分享的窗口。运行 panecast share create 名称 来创建。'); return; }
    for (const share of shares) {
      const terminals = shareTerminals(share).length;
      console.log(`${share.id}\t${share.name}\t${share.revoked_at ? '已停止' : '分享中'}${share.tasks ? '（任务接口）' : share.full ? '（完整权限）' : share.network === 'open' ? '（联网）' : ''}${terminals > 1 ? ` · ${terminals} 个终端` : ''}${share.terminals_locked ? ' · 访客不能新建终端' : ''}\t${share.directory}`);
      for (const [index, guest] of share.guests.entries()) {
        console.log(`  ${index + 1}. ${guest.label || '未命名'}\t${guest.revoked_at ? '已撤销' : '有效'}\t${guest.created_at.slice(0, 16).replace('T', ' ')}`);
      }
    }
    return;
  }
  if (action === 'tasks') {
    const { shares, share } = await store.find(args[1]);
    if (share.tasks !== true) throw new Error('这个分享没有开启任务接口（创建时加 --full --tasks）');
    const keep = flag(args, '--keep-days');
    if (keep !== undefined) {
      const days = Number(keep);
      if (!Number.isInteger(days) || days < 0 || days > 3650) throw new Error('--keep-days 需要 0 到 3650 的整数（0 表示一直保留）');
      share.task_keep_days = days;
      await store.write(shares);
      console.log(days ? `任务结束 ${days} 天后删除它在分享目录 tasks/ 下的文件夹（附件和产出）。` : '任务的附件和产出会一直保留。');
      return;
    }
    let tasks = [];
    try { tasks = JSON.parse(await readFile(join(sharesDirectory(config), share.id, 'tasks.json'), 'utf8')).tasks ?? []; } catch { /* none yet */ }
    if (!tasks.length) { console.log('还没有任务。'); printTaskUsage(config); return; }
    const labels = { queued: '排队', sending: '发送中', running: '进行中', done: '完成', failed: '失败', canceled: '已取消' };
    for (const task of tasks.slice(-Number(flag(args, '--limit') ?? 20)).reverse()) {
      const line = task.text.replace(/\s+/g, ' ').slice(0, 40);
      console.log(`${task.id}\t${task.agent ?? 'claude'}\t${labels[task.status] ?? task.status}\t${task.created_at.slice(0, 16).replace('T', ' ')}\t${line}${task.error ? `\t${task.error}` : ''}`);
    }
    return;
  }
  if (action === 'revoke') {
    const { shares, share } = await store.find(args[1]);
    const which = flag(args, '--guest');
    // A guest revoked here earlier but not yet removed from the broker is retried.
    const targets = share.guests.filter((guest, index) => !guest.removed_at && (!which || guest.label === which || String(index + 1) === which));
    if (which && !targets.length) throw new Error('找不到这个访客的有效密钥');
    const guests = new BrokerGuests(config.broker);
    const now = new Date().toISOString();
    // Mark locally first: the hub then refuses these guests even if the broker cannot be reached.
    for (const guest of targets) guest.revoked_at ??= now;
    if (!which) share.revoked_at ??= now;
    await store.write(shares);
    const failed = [];
    for (const guest of targets) {
      try { await guests.revoke(guest.device_id); guest.removed_at = new Date().toISOString(); } catch { failed.push(guest); }
    }
    await store.write(shares);
    console.log(which ? `已撤销「${which}」的密钥。` : `已停止分享「${share.name}」，所有密钥都已失效。cmux 里的窗口保留，可以自己关闭。`);
    if (failed.length) console.log(`有 ${failed.length} 个密钥没能在中转服务器上删除；这台电脑已经拒绝它们，网络恢复后再运行一次 revoke 即可清理。`);
    return;
  }
  throw new Error('用法：panecast share create 名称 [--dir 目录] [--guest 名字] [--allow-domain 域名] [--net | --full [--tasks]] | key 分享 [--guest 名字] | reopen 分享 | add 分享 [--agent claude|codex|agy] [--model 模型] | add 分享 --existing | add 分享 --surface 终端 | lock 分享 | unlock 分享 | list | tasks 分享 [--keep-days 天数] | revoke 分享 [--guest 名字或序号]');
}

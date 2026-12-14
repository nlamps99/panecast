import { open, readdir, realpath, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { RpcError } from '../tmux.mjs';
import { conversationUserImages, conversationUserText, visibleUserText } from './conversation-visibility.mjs';
import { isImageFilePath, normalizeConversationImages } from './conversation-images.mjs';

const FOLDER_TAIL_BYTES = 512 * 1024;

/**
 * The folders a Claude Code or Codex session worked in, the latest first,
 * from its record's tail (`cwd` on each Claude line, `payload.cwd` on
 * Codex's turn context), with when each was last seen. A relative path the
 * agent printed is relative to one of them.
 */
export async function recentFolders(file, { max = 8 } = {}) {
  let handle;
  try { handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return []; }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - FOLDER_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const seen = new Map();
    let order = 0;
    for (const line of buffer.toString('utf8').split('\n')) {
      if (!line.includes('cwd')) continue;
      let entry; try { entry = JSON.parse(line); } catch { continue; }
      const cwd = typeof entry?.cwd === 'string' ? entry.cwd : typeof entry?.payload?.cwd === 'string' ? entry.payload.cwd : null;
      if (!cwd || !cwd.startsWith('/')) continue;
      const at = Date.parse(entry.timestamp ?? '') || 0;
      seen.set(cwd, { path: cwd, at, order: ++order });
    }
    return [...seen.values()].sort((a, b) => b.order - a.order).slice(0, max).map(({ path, at }) => ({ path, at }));
  } catch { return []; }
  finally { await handle.close().catch(() => {}); }
}

const WINDOW = 4 * 1024 * 1024;
/** Newest pages kept per reader: one per open terminal is the common case. */
const HEADS_CACHED = 64;
/** Older pages kept, by size: scrolling back or searching a whole conversation reads them again. */
const PAGES_CACHED_BYTES = 48 * 1024 * 1024;
/**
 * Parsed records of the newest window, kept per transcript (by raw bytes
 * covered) so a transcript that grew is read and parsed only from where the
 * last read stopped. A visible terminal is read about once a second while
 * its agent writes.
 */
const TAILS_CACHED_BYTES = 24 * 1024 * 1024;
/** Bytes before the parsed end that must still match: a rewritten file is read afresh. */
const TAIL_CHECK = 4096;
/** Claude user records that end a turn rather than start one. */
const TURN_ENDED = /^\s*(?:<local-command-(?:stdout|stderr)>|\[Request interrupted by user)/;
/** How long the running Claude Code must have been idle before its record's open prompt counts as abandoned. */
export const CLAUDE_IDLE_MS = 5000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clipped = (value, limit = 16000) => typeof value === 'string' ? value.slice(0, limit) : '';
const blocks = value => Array.isArray(value) ? value : typeof value === 'string' ? [{ type: 'text', text: value }] : [];
const body = value => clipped(blocks(value).filter(p => ['text', 'input_text', 'output_text'].includes(String(p?.type).toLowerCase())).map(p => clipped(p.text)).join('\n'));
const blockImages = value => normalizeConversationImages(blocks(value).flatMap(p => {
  if (!p || typeof p !== 'object') return [];
  const type = String(p.type ?? '');
  if (!['image', 'localImage', 'input_image', 'output_image'].includes(type)) return [];
  const src = p.source && typeof p.source === 'object' ? p.source : {};
  const path = typeof p.path === 'string' ? p.path : typeof p.file_path === 'string' ? p.file_path : typeof src.path === 'string' ? src.path : null;
  if (path) return [{ path }];
  const dataUrl = typeof p.image_url === 'string' ? p.image_url : typeof p.url === 'string' ? p.url : p.image_url?.url;
  if (typeof dataUrl === 'string' && /^data:image\//i.test(dataUrl)) return [{ dataUrl }];
  if (src.type === 'base64' && typeof src.data === 'string') return [{ base64: src.data, mime_type: src.media_type }];
  return [];
}));
const display = value => value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
const command = value => Array.isArray(value) ? value.length >= 3 && ['-lc', '-c'].includes(value[1]) ? clipped(value.slice(2).join(' '), 2000) : clipped(value.join(' '), 2000) : clipped(value, 2000);
const state = value => /fail|error|denied/i.test(value ?? '') ? 'failed' : /progress|running/i.test(value ?? '') ? 'inProgress' : 'completed';

function question(input) {
  const questions = input?.questions;
  if (!Array.isArray(questions)) return '';
  return questions.map(q => [q.question ?? q.title, ...(q.options ?? []).map(o => typeof o === 'string' ? o : `${o.label}${o.description ? `：${o.description}` : ''}`)].filter(Boolean).join('\n')).join('\n\n');
}

/** An Antigravity prompt is wrapped as <USER_REQUEST>…</USER_REQUEST><ADDITIONAL_METADATA>…. */
function antigravityUserText(content) {
  const text = typeof content === 'string' ? content : '';
  const request = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(text)?.[1] ?? text.replace(/<ADDITIONAL_METADATA>[\s\S]*?(?:<\/ADDITIONAL_METADATA>|$)/gi, '');
  return visibleUserText(request.trim());
}

/** Antigravity tool arguments: each value is itself JSON-encoded. */
function antigravityArgs(args) {
  const out = {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return out;
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === 'string') { try { out[key] = JSON.parse(value); continue; } catch {} }
    out[key] = value;
  }
  return out;
}

/** How many recent versions of a conversation's head a `delta` read can start from. */
const REVISIONS_KEPT = 8;

/**
 * What a client needs to mark a terminal running or finished: the newest
 * question, the newest final reply (its first 500 characters) and the last
 * entry, without the rest of the conversation.
 */
export function summaryItems(items) {
  const keep = new Set([items.findLast(item => item.type === 'userMessage'),
    items.findLast(item => item.type === 'agentMessage' && item.needsInput !== true && item.phase === 'final'), items.at(-1)]);
  return items.filter(item => keep.has(item)).map(({ id, type, sequence, updatedSequence, timestamp, phase, needsInput, text }) => ({ id, type, sequence, updatedSequence, timestamp,
    ...(phase === undefined ? {} : { phase }), ...(needsInput === undefined ? {} : { needsInput }),
    ...(type === 'agentMessage' && typeof text === 'string' ? { text: text.slice(0, 500) } : {}) }));
}

/** Only public messages and tool details leave the host; reasoning/auth records are ignored. */
export function parseConversation(records, provider, sessionId, options = {}) {
  const result = new Map();
  let branch = [], parent = null;
  let active = false, knownActivity = false;
  const put = (id, type, fields, record, block = 0) => {
    if (!id) return;
    const sequence = record.offset * 1000 + block;
    const previous = result.get(id);
    result.set(id, { ...previous, id, type, ...fields, sequence: Math.min(previous?.sequence ?? sequence, sequence),
      updatedSequence: sequence, timestamp: Date.parse(record.value.timestamp ?? '') || 0 });
  };
  if (provider === 'codex') {
    // Child-thread events can appear in a parent rollout. Filter before
    // choosing the canonical format or deriving task activity.
    records = records.filter(({ value: r }) => {
      const p = r.payload ?? {}, item = p.item ?? {};
      return [p.thread_id, p.threadId, item.thread_id, item.threadId].every(id => !id || id === sessionId);
    });
    const rawUsers = new Map(records.filter(r => r.value.type === 'response_item' && r.value.payload?.role === 'user' && r.value.payload.id)
      .map(r => [r.value.payload.id, r.value.payload]));
    const canonical = records.some(r => r.value.type === 'event_msg' && r.value.payload?.type === 'item_completed');
    const eventUsers = records.some(r => r.value.type === 'event_msg' && r.value.payload?.type === 'user_message');
    for (const record of records) {
      const r = record.value, p = r.payload ?? {};
      if (p.thread_id && p.thread_id !== sessionId) continue;
      if (r.type === 'event_msg' && p.type === 'task_started') { active = true; knownActivity = true; }
      if (r.type === 'event_msg' && ['task_complete', 'turn_aborted'].includes(p.type)) { active = false; knownActivity = true; }
      if (r.type === 'event_msg' && p.type === 'item_completed') {
        if (!knownActivity) active = true;
        const item = p.item ?? {}, type = String(item.type).toLowerCase();
        const id = `${p.turn_id ?? 'turn'}:${typeof item.id === 'string' ? item.id : record.offset}`;
        if (type === 'usermessage') {
          const rawUser = rawUsers.get(item.id) ?? item;
          const text = conversationUserText(rawUser);
          const images = normalizeConversationImages(conversationUserImages(rawUser));
          if (text) put(id, 'userMessage', { content: [{ type: 'text', text: clipped(text) }], ...(images.length ? { images } : {}), ...(item.client_id ? { clientId: item.client_id } : {}) }, record);
        } else if (type === 'agentmessage' && item.phase !== 'analysis') {
          const text = body(item.content); if (text) put(id, 'agentMessage', { text, phase: ['final', 'final_answer'].includes(item.phase) ? 'final' : 'commentary' }, record);
          if (['final', 'final_answer'].includes(item.phase)) active = false;
        } else if (type === 'commandexecution') put(id, 'commandExecution', { command: command(item.command), aggregatedOutput: clipped(item.aggregated_output, 6000), status: item.exit_code ? 'failed' : state(item.status) }, record);
        else if (type === 'filechange') put(id, 'fileChange', { status: state(item.status), changes: Object.entries(item.changes ?? {}).slice(0, 20).map(([path, change]) => ({ path: clipped(path, 500), diff: clipped(change?.unified_diff, 2000) })) }, record);
        else if (/tool|websearch|collab|imagegeneration/.test(type) && type !== 'reasoning') {
          const images = blockImages(item.output ?? item.result ?? item.images);
          put(id, 'toolExecution', { tool: clipped(item.tool ?? item.name ?? item.type, 100), text: clipped(display(item.output ?? item.result), 4000), ...(images.length ? { images } : {}), status: state(item.status) }, record);
        }
      }
      const asksUser = /(?:^|[./])request_user_input(?:_async)?$/.test(p.name ?? '');
      if (r.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type) && asksUser) {
        let input; try { input = JSON.parse(p.arguments ?? p.input); } catch {}
        const text = question(input); if (text) put(`${p.call_id}:question`, 'agentMessage', { text, needsInput: true }, record);
      }
      if (canonical) continue;
      if (r.type === 'event_msg' && p.type === 'user_message') {
        const text = visibleUserText(p.message ?? ''); if (text) put(`user:${record.offset}`, 'userMessage', { content: [{ type: 'text', text: clipped(text) }] }, record);
      } else if (r.type === 'response_item' && p.type === 'message') {
        const text = body(p.content), id = p.id ?? `message:${record.offset}`;
        if (p.role === 'assistant' && p.channel !== 'analysis' && (!p.recipient || p.recipient === 'all') && text) put(id, 'agentMessage', { text, phase: ['final', 'final_answer'].includes(p.phase ?? p.channel) ? 'final' : 'commentary' }, record);
        else if (p.role === 'user' && !eventUsers) {
          const userText = conversationUserText(p);
          const images = normalizeConversationImages(conversationUserImages(p));
          if (userText) put(id, 'userMessage', { content: [{ type: 'text', text: clipped(userText) }], ...(images.length ? { images } : {}) }, record);
        }
      } else if (r.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(p.type) && !asksUser) {
        let input; try { input = JSON.parse(p.arguments ?? p.input); } catch { input = {}; }
        const filePath = input?.path ?? input?.file_path ?? input?.Path;
        const images = isImageFilePath(filePath) ? [{ path: filePath }] : [];
        put(p.call_id ?? p.id, /exec|shell/.test(p.name) ? 'commandExecution' : 'toolExecution', {
          command: command(input.cmd ?? input.command), tool: clipped(p.name, 100), text: clipped(display(input), 2000), ...(images.length ? { images } : {}), status: 'inProgress',
        }, record);
      } else if (r.type === 'response_item' && ['function_call_output', 'custom_tool_call_output'].includes(p.type)) {
        const id = p.call_id, old = result.get(id);
        const images = old?.images?.length ? old.images : blockImages(p.output);
        const outText = Array.isArray(p.output) ? (body(p.output) || (images.length ? '[图片]' : '')) : display(p.output);
        put(id, old?.type ?? 'toolExecution', { aggregatedOutput: clipped(outText, 6000), text: clipped(outText, 6000), ...(images.length ? { images } : {}), status: /(?:exited with code|exit_code["\s:]+)[1-9]/i.test(outText) ? 'failed' : 'completed' }, record);
      }
    }
  } else if (provider === 'antigravity') {
    // brain/<id>/.system_generated/logs/transcript.jsonl: one line per step
    // (USER_INPUT, PLANNER_RESPONSE with tool_calls, GENERIC tool results,
    // CHECKPOINT compaction, ERROR_MESSAGE, system reminders). A running step
    // can be flushed again under the same step_index; the last copy counts.
    // Results carry no call id: they answer the pending calls in order.
    const steps = new Map();
    for (const record of records) {
      const r = record.value;
      if (!Number.isSafeInteger(r?.step_index)) continue;
      steps.set(r.step_index, { offset: steps.get(r.step_index)?.offset ?? record.offset, value: r });
    }
    const pending = [];
    for (const step of [...steps.values()].sort((a, b) => a.offset - b.offset)) {
      const r = step.value, at = { offset: step.offset, value: { timestamp: r.created_at } }, id = `step:${r.step_index}`;
      if (r.type === 'USER_INPUT') {
        const text = antigravityUserText(r.content);
        if (text) { put(id, 'userMessage', { content: [{ type: 'text', text: clipped(text) }] }, at); active = true; }
        pending.length = 0;
      } else if (r.type === 'PLANNER_RESPONSE') {
        const calls = Array.isArray(r.tool_calls) ? r.tool_calls.slice(0, 64) : [];
        const text = typeof r.content === 'string' ? clipped(r.content.trim()) : '';
        if (text) put(id, 'agentMessage', { text, phase: !calls.length && r.status === 'DONE' ? 'final' : 'commentary' }, at);
        calls.forEach((call, index) => {
          const args = antigravityArgs(call?.args), name = clipped(String(call?.name ?? 'tool'), 100);
          const shell = /command|shell|bash|terminal/i.test(name), line = args.CommandLine ?? args.command ?? args.Command ?? args.cmd;
          const filePath = args.Path ?? args.path ?? args.file_path;
          const images = isImageFilePath(filePath) ? [{ path: filePath }] : [];
          const callId = `${id}:call:${index}`;
          put(callId, shell ? 'commandExecution' : 'toolExecution', { tool: name, command: shell ? command(line) : clipped(display(args), 2000), text: clipped(display(args), 2000), ...(images.length ? { images } : {}), status: 'inProgress' }, at, index + 1);
          pending.push(callId);
        });
        if (r.status === 'RUNNING' || calls.length) active = true;
        else if (r.status === 'DONE') active = false;
      } else if (r.type === 'GENERIC') {
        const callId = pending.shift();
        if (!callId) continue;
        const output = typeof r.content === 'string' ? r.content : display(r.content);
        put(callId, result.get(callId)?.type ?? 'toolExecution', { aggregatedOutput: clipped(output, 6000), text: clipped(output, 6000),
          status: r.status === 'ERROR' || r.error ? 'failed' : r.status === 'RUNNING' ? 'inProgress' : 'completed' }, at);
      } else if (r.type === 'ERROR_MESSAGE') {
        const text = clipped(display(r.error ?? r.content));
        if (text) put(id, 'agentMessage', { text: `出错：${text}`, phase: 'final' }, at);
        active = false;
      }
    }
  } else {
    // Claude stores branches in one file. Follow only the current main leaf.
    records = records.filter(r => !r.value.sessionId || r.value.sessionId === sessionId);
    const byUuid = new Map(records.filter(r => r.value.uuid).map(r => [r.value.uuid, r]));
    let leaf = records.findLast(r => ['user', 'assistant'].includes(r.value.type) && !r.value.isSidechain);
    const marker = records.findLast(r => r.value.type === 'last-prompt' && r.value.leafUuid);
    const requestedLeaf = options.leaf ?? (marker && marker.offset > (leaf?.offset ?? -1) ? marker.value.leafUuid : null);
    if (requestedLeaf) leaf = byUuid.get(requestedLeaf);
    const chain = new Set(); let cursor = leaf;
    parent = requestedLeaf ?? null;
    // A compaction boundary starts a new chain (no parentUuid) and names the
    // conversation it summarized in logicalParentUuid: keep walking into it,
    // or a compacted conversation shows nothing but its hidden summary.
    while (cursor && !chain.has(cursor.value.uuid)) { chain.add(cursor.value.uuid); parent = cursor.value.parentUuid ?? cursor.value.logicalParentUuid ?? null; cursor = byUuid.get(parent); }
    branch = records.filter(r => chain.has(r.value.uuid)).map(r => ({ offset: r.offset, uuid: r.value.uuid }));
    const visible = records.filter(r => !r.value.isSidechain && chain.has(r.value.uuid));
    for (const record of visible) {
      const r = record.value, message = r.message ?? {};
      if (!['user', 'assistant'].includes(r.type)) continue;
      const content = blocks(message.content);
      for (let i = 0; i < Math.min(content.length, 128); i++) {
        const b = content[i], id = `${r.uuid}:${i}`;
        if (b.type === 'text' && r.type === 'user' && !r.isMeta && !r.isCompactSummary) {
          const text = visibleUserText(b.text ?? ''); if (text) put(id, 'userMessage', { content: [{ type: 'text', text: clipped(text) }] }, record, i);
        } else if (b.type === 'text' && r.type === 'assistant' && b.text) put(id, 'agentMessage', { text: clipped(b.text), phase: message.stop_reason === 'end_turn' ? 'final' : 'commentary' }, record, i);
        else if (b.type === 'image' && r.type === 'user') {
          const images = blockImages([b]);
          put(id, 'userMessage', { content: [{ type: 'text', text: '[图片]' }], ...(images.length ? { images } : {}) }, record, i);
        } else if (b.type === 'tool_use') {
          const text = b.name === 'AskUserQuestion' ? question(b.input) : '';
          if (text) put(`${b.id}:question`, 'agentMessage', { text, needsInput: true }, record, i);
          const type = b.name === 'Bash' ? 'commandExecution' : ['Edit', 'Write', 'MultiEdit'].includes(b.name) ? 'fileChange' : 'toolExecution';
          const filePath = b.input?.file_path ?? b.input?.path;
          const images = ['Read', 'View'].includes(b.name) && isImageFilePath(filePath) ? [{ path: filePath }] : [];
          put(b.id, type, { command: type === 'toolExecution' ? clipped(display(b.input), 2000) : command(b.input?.command), tool: clipped(b.name, 100), text: clipped(display(b.input), 2000), ...(images.length ? { images } : {}), status: 'inProgress',
            ...(type === 'fileChange' ? { changes: [{ path: clipped(b.input?.file_path, 500), diff: clipped([b.input?.old_string, b.input?.new_string ?? b.input?.content].filter(Boolean).join('\n'), 2000) }] } : {}) }, record, i);
          active = true;
        } else if (b.type === 'tool_result') {
          const old = result.get(b.tool_use_id);
          const images = old?.images?.length ? old.images : blockImages(b.content);
          const rawOutput = typeof b.content === 'string' ? b.content : body(b.content);
          const output = rawOutput || (images.length ? '[图片]' : '');
          put(b.tool_use_id, old?.type ?? 'toolExecution', { aggregatedOutput: clipped(output, 6000), text: clipped(output, 6000), ...(images.length ? { images } : {}), status: b.is_error ? 'failed' : 'completed' }, record, i);
        }
      }
      // Claude stores compaction context as a user record even while idle.
      // Only an actual user turn can start work; metadata and summaries cannot.
      if (r.type === 'user' && !r.isMeta && !r.isCompactSummary && content.some(c => c.type === 'text' || c.type === 'image')) active = true;
      // A local command (/model, /compact) answers itself without a model turn,
      // and an interrupted turn ends with a marker written as the user's.
      if (r.type === 'user' && content.some(c => c.type === 'text' && TURN_ENDED.test(c.text ?? ''))) active = false;
      if (r.type === 'assistant' && (message.stop_reason === 'end_turn' || (content.some(c => c.type === 'text') && !content.some(c => c.type === 'tool_use')))) active = false;
    }
  }
  return { items: [...result.values()].sort((a, b) => a.sequence - b.sequence), active, branch, parent };
}

export class TerminalConversationReader {
  constructor(options = {}) {
    this.home = options.home ?? homedir(); this.codexHome = options.codexHome ?? process.env.CODEX_HOME ?? join(this.home, '.codex'); this.claudeHome = options.claudeHome ?? process.env.CLAUDE_CONFIG_DIR ?? join(this.home, '.claude'); this.antigravityHome = options.antigravityHome ?? join(this.home, '.gemini', 'antigravity-cli');
    this.files = new Map(); this.heads = new Map(); this.pages = new Map(); this.pageBytes = 0;
    /** Per head: the item hashes of its last few revisions, so a `delta` read gets only what changed. */
    this.revisions = new Map();
    this.window = options.window ?? WINDOW; this.tails = new Map(); this.tailBytes = 0; this.tailWork = new Map();
  }
  /**
   * The newest window's records when the transcript only grew since the
   * last read: the cached records plus those appended, without the ones that
   * fell out of the window. Null when the file is not the one cached (or
   * was rewritten); the caller then reads the window afresh.
   */
  async appended(key, handle, info, epoch) {
    const previous = this.tailWork.get(key) ?? Promise.resolve();
    // One update per transcript at a time; each request has its own handle and size.
    const work = previous.catch(() => {}).then(() => this.extendTail(key, handle, info, epoch));
    this.tailWork.set(key, work);
    try { return await work; } finally { if (this.tailWork.get(key) === work) this.tailWork.delete(key); }
  }
  async extendTail(key, handle, info, epoch) {
    const tail = this.tails.get(key);
    // Grown by more than a window: only its last window counts, so read that afresh.
    if (!tail || tail.epoch !== epoch || info.size < tail.end || info.size - tail.end > this.window) return null;
    const probe = Buffer.alloc(tail.check.length);
    await handle.read(probe, 0, probe.length, tail.end - probe.length);
    if (!probe.equals(tail.check) || this.tails.get(key) !== tail) return null;
    if (info.size > tail.end) {
      const buffer = Buffer.alloc(info.size - tail.end); await handle.read(buffer, 0, buffer.length, tail.end);
      let index = 0, parsed = 0;
      while (index < buffer.length) {
        const end = buffer.indexOf(10, index); if (end < 0) break;
        try { tail.records.push({ offset: tail.end + index, value: JSON.parse(buffer.toString('utf8', index, end)) }); } catch {}
        index = end + 1;
        if (++parsed % 64 === 0) await new Promise(resolve => setImmediate(resolve));
      }
      const consumed = buffer.subarray(0, index);
      tail.check = Buffer.from(consumed.length >= TAIL_CHECK ? consumed.subarray(consumed.length - TAIL_CHECK) : Buffer.concat([tail.check, consumed]).subarray(-TAIL_CHECK));
      tail.end += index;
    }
    const start = Math.max(0, info.size - this.window);
    let first = 0; while (first < tail.records.length && tail.records[first].offset < start) first++;
    if (first) tail.records = tail.records.slice(first);
    if (!tail.records.length) return null;
    this.keepTail(key, tail);
    return tail.records.slice();
  }
  keepTail(key, tail) {
    const old = this.tails.get(key);
    if (old) { this.tails.delete(key); this.tailBytes -= old.bytes; }
    tail.bytes = tail.end - (tail.records[0]?.offset ?? tail.end);
    this.tails.set(key, tail); this.tailBytes += tail.bytes;
    while (this.tailBytes > TAILS_CACHED_BYTES && this.tails.size > 1) {
      const [oldest, entry] = this.tails.entries().next().value;
      this.tails.delete(oldest); this.tailBytes -= entry.bytes;
    }
  }
  async find(provider, id) {
    // Antigravity keeps each conversation in a folder named by its id.
    if (provider === 'antigravity') {
      let root; try { root = await realpath(this.antigravityHome); } catch { return null; }
      try {
        const actual = await realpath(join(root, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'));
        return actual.startsWith(root + sep) && (await lstat(actual)).isFile() ? actual : null;
      } catch { return null; }
    }
    const key = `${provider}:${id}`, cached = this.files.get(key);
    if (cached) { try { if ((await lstat(cached.path)).isFile() && (await realpath(cached.path)).startsWith(cached.root + sep)) return cached.path; } catch {} this.files.delete(key); }
    const roots = provider === 'codex' ? [join(this.codexHome, 'sessions'), join(this.codexHome, 'archived_sessions')] : [join(this.claudeHome, 'projects')];
    for (const configured of roots) {
      let root; try { root = await realpath(configured); } catch { continue; }
      const queue = [root], found = []; let visited = 0;
      while (queue.length && visited < 100000) {
        const directory = queue.shift(); let entries; try { entries = await readdir(directory, { withFileTypes: true }); } catch { continue; }
        for (const entry of entries) {
          visited++; const path = join(directory, entry.name);
          if (entry.isDirectory()) queue.push(path);
          else if (entry.isFile() && entry.name.endsWith(`${id}.jsonl`)) {
            const actual = await realpath(path); if (actual.startsWith(root + sep)) found.push(actual);
          }
        }
      }
      if (found.length > 1) throw new RpcError('conversation_ambiguous', '这段对话有多份记录，请先使用终端视图');
      if (found.length) { this.files.set(key, { path: found[0], root }); return found[0]; }
    }
    return null;
  }
  async read(binding, params = {}) {
    const provider = binding?.kind, id = binding?.checkpoint_id;
    if (!['codex', 'claude', 'antigravity'].includes(provider) || !UUID.test(id ?? '')) return { available: false, provider: 'terminal', conversation_id: null, items: [], next_cursor: null };
    const base = { provider, conversation_id: id, name: provider === 'codex' ? 'Codex' : provider === 'antigravity' ? 'Antigravity' : 'Claude Code' };
    const location = typeof binding.execution_location === 'string' ? binding.execution_location : binding.execution_location?.kind;
    if (binding.remote_surface_id || binding.remote_pty_session_id || (location && location !== 'local')) return { ...base, available: false, items: [], next_cursor: null };
    const file = await this.find(provider, id);
    if (!file) return { ...base, available: false, items: [], next_cursor: null };
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat(), epoch = `${info.dev}:${info.ino}:${info.birthtimeMs}`, fileRevision = `${id}:${epoch}:${info.size}:${info.mtimeMs}`;
      const limit = Math.max(20, Math.min(150, Number.isInteger(params.limit) ? params.limit : 80)), cacheKey = `${provider}:${id}:${limit}`;
      // A prompt with no reply after it (interrupted before the first word
      // leaves no marker) reads as running until the next turn; the running
      // Claude Code says whether it is (claude-processes.mjs).
      const idle = Number.isFinite(binding.idle_since) && Date.now() - binding.idle_since >= CLAUDE_IDLE_MS;
      const running = value => value.active && !(idle && value.items?.at(-1)?.type === 'userMessage');
      const reply = entry => {
        let previous;
        if (typeof params.branch === 'string' && params.branch.length <= 4096) { try { previous = JSON.parse(Buffer.from(params.branch, 'base64url').toString('utf8')); } catch {} }
        const reset = Boolean(previous && (previous.id !== id || previous.epoch !== epoch || (previous.offset >= entry.start && !entry.ancestors.has(previous.uuid))));
        const value = entry.value;
        const active = running(value);
        if (!params.cursor && params.revision === value.revision && !reset) return { ...base, available: true, generation: value.generation, revision: value.revision, active, branch: value.branch,
          unchanged: true, head_sequence: info.size * 1000, ...(params.summary === true ? { summary: true } : {}) };
        if (!params.cursor && params.summary === true) return { ...value, active, items: summaryItems(value.items), next_cursor: null, summary: true, ...(reset ? { reset: true } : {}) };
        const known = !params.cursor && params.delta === true && !reset ? this.revisions.get(cacheKey)?.get(params.revision) : null;
        if (known) return { ...value, active, items: value.items.filter(item => known.get(item.id) !== entry.hashes.get(item.id)), item_ids: value.items.map(item => item.id), delta: true };
        return { ...value, active, ...(reset ? { reset: true } : {}) };
      };
      const cached = this.heads.get(cacheKey);
      if (!params.cursor && cached?.fileRevision === fileRevision) return reply(cached);
      // Records are only appended, and a cursor names the file it came from:
      // an older page reads the same until the file is replaced. Antigravity
      // rewrites its transcript in place when it compacts, so it is not kept.
      const pageKey = params.cursor && provider !== 'antigravity' ? `${cacheKey}:${params.cursor}` : null, page = pageKey && this.pages.get(pageKey);
      if (page && page.epoch === epoch) { this.pages.delete(pageKey); this.pages.set(pageKey, page); return page.value; }
      if (page) { this.pages.delete(pageKey); this.pageBytes -= page.bytes; }
      const generation = createHash('sha256').update(epoch).digest('hex').slice(0, 16);
      // The newest window of a transcript that only grew: parse just the new
      // lines. Antigravity rewrites its transcript in place, so it is read whole.
      const tailKey = !params.cursor && provider !== 'antigravity' ? `${provider}:${id}` : null;
      let records = tailKey ? await this.appended(tailKey, handle, info, epoch) : null, start = Math.max(0, info.size - this.window), leaf;
      if (!records) {
        // Validate the file's own identity, not just its filename. A cached
        // window was checked when its file (epoch) was first read.
        let first = Buffer.alloc(Math.min(info.size, 65536)); await handle.read(first, 0, first.length, 0);
        if (first.indexOf(10) < 0 && first.length < info.size) { first = Buffer.alloc(Math.min(info.size, 2 * 1024 * 1024)); await handle.read(first, 0, first.length, 0); }
        const head = first.toString('utf8').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
        const identity = head.find(r => provider === 'codex' ? r.type === 'session_meta' : r.sessionId);
        // An Antigravity transcript names no conversation; its folder does (find()).
        const actualId = provider === 'antigravity' ? id : provider === 'codex' ? identity?.payload?.id ?? identity?.payload?.session_id : identity?.sessionId;
        if (actualId !== id) throw new RpcError('conversation_identity', '对话记录与当前终端不一致，请刷新后重试');
        let before = info.size;
        if (params.cursor) {
          if (typeof params.cursor !== 'string' || params.cursor.length > 4096) throw new RpcError('invalid_params', '历史位置无效');
          let value; try { value = JSON.parse(Buffer.from(params.cursor, 'base64url').toString('utf8')); } catch {}
          if (value?.id !== id || value?.epoch !== epoch || !Number.isSafeInteger(value?.before) || value.before <= 0 || value.before > info.size) throw new RpcError('cursor_expired', '对话历史已更新，请刷新后重试');
          if (value.leaf && (typeof value.leaf !== 'string' || value.leaf.length > 200)) throw new RpcError('invalid_params', '历史位置无效');
          before = value.before;
          leaf = value.leaf;
        }
        start = Math.max(0, before - this.window); records = [];
        for (let tries = 0; tries < 4; tries++) {
          const readStart = start ? start - 1 : 0;
          const buffer = Buffer.alloc(before - readStart); await handle.read(buffer, 0, buffer.length, readStart);
          const firstNewline = buffer.indexOf(10);
          let index = start ? firstNewline < 0 ? buffer.length : firstNewline + 1 : 0;
          while (index < buffer.length) {
            const end = buffer.indexOf(10, index); if (end < 0) break;
            try { records.push({ offset: readStart + index, value: JSON.parse(buffer.toString('utf8', index, end)) }); } catch {}
            index = end + 1;
            if (records.length % 64 === 0) await new Promise(resolve => setImmediate(resolve));
          }
          // The newest window, read up to the file's end: later reads extend it.
          if (tailKey && tries === 0 && records.length) {
            const end = readStart + index;
            this.keepTail(tailKey, { epoch, end, records: records.slice(), check: Buffer.from(buffer.subarray(Math.max(0, index - TAIL_CHECK), index)) });
          }
          if (records.length || !start) break;
          before = start; start = Math.max(0, before - this.window);
        }
      }
      const parsed = parseConversation(records, provider, id, { leaf });
      const ordered = [...parsed.items].sort((a, b) => a.updatedSequence - b.updatedSequence);
      const cutoff = ordered.length > limit ? Math.floor(ordered[ordered.length - limit].updatedSequence / 1000) : records[0]?.offset ?? start;
      const items = parsed.items.filter(item => Math.floor(item.updatedSequence / 1000) >= cutoff);
      const ancestor = parsed.branch.findLast(record => record.offset < cutoff)?.uuid ?? parsed.parent;
      const next = cutoff > 0 ? Buffer.from(JSON.stringify({ id, epoch, before: cutoff, ...(provider === 'claude' && ancestor ? { leaf: ancestor } : {}) })).toString('base64url') : null;
      const revision = createHash('sha256').update(JSON.stringify([id, generation, parsed.active, items])).digest('hex').slice(0, 24);
      const latest = parsed.branch.at(-1);
      const branch = latest ? Buffer.from(JSON.stringify({ id, epoch, uuid: latest.uuid, offset: latest.offset })).toString('base64url') : null;
      const value = { ...base, available: true, generation, revision, active: parsed.active, branch, head_sequence: info.size * 1000, items, next_cursor: next };
      const entry = { fileRevision, value, start: records[0]?.offset ?? start, ancestors: new Set(parsed.branch.map(record => record.uuid)) };
      if (!params.cursor) {
        entry.hashes = new Map(items.map(item => [item.id, createHash('sha1').update(JSON.stringify(item)).digest('base64')]));
        this.heads.delete(cacheKey); this.heads.set(cacheKey, entry);
        const revisions = this.revisions.get(cacheKey) ?? new Map();
        revisions.delete(revision); revisions.set(revision, entry.hashes); this.revisions.set(cacheKey, revisions);
        while (revisions.size > REVISIONS_KEPT) revisions.delete(revisions.keys().next().value);
        while (this.heads.size > HEADS_CACHED) { const oldest = this.heads.keys().next().value; this.heads.delete(oldest); this.revisions.delete(oldest); }
      } else if (pageKey) {
        const bytes = JSON.stringify(value).length * 2;
        this.pages.set(pageKey, { epoch, value, bytes }); this.pageBytes += bytes;
        while (this.pageBytes > PAGES_CACHED_BYTES && this.pages.size > 1) {
          const [key, oldest] = this.pages.entries().next().value;
          this.pages.delete(key); this.pageBytes -= oldest.bytes;
        }
      }
      return reply(entry);
    } finally { await handle.close(); }
  }
}

export function localConversationSource(url) {
  const endpoint = new URL(url);
  return ['ws:', 'wss:'].includes(endpoint.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
}

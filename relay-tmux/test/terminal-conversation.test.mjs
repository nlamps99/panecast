import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm, symlink, open, truncate, stat, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { parseConversation, TerminalConversationReader, localConversationSource } from '../src/hub/terminal-conversation.mjs';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const records = values => values.map((value, i) => ({ value, offset: i * 100 }));
const completed = (item, turn = 't') => ({ type: 'event_msg', payload: { type: 'item_completed', thread_id: id, turn_id: turn, item } });
const user = text => ({ type: 'UserMessage', id: 'u', content: [{ type: 'text', text }] });
const agent = text => ({ type: 'AgentMessage', id: 'a', content: [{ type: 'text', text }], phase: 'final' });
const claude = (uuid, parentUuid, type, content, extra = {}) => ({ sessionId: id, uuid, parentUuid, type, message: { content }, ...extra });
const jsonl = values => values.map(value => JSON.stringify(value) + '\n').join('');
async function fixture(t, provider, values) {
  const home = await mkdtemp(join(tmpdir(), 'panecast-chat-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, provider === 'codex' ? '.codex/sessions/2026/11/07' : '.claude/projects/project', `${id}.jsonl`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, jsonl(values));
  return { home, file, reader: new TerminalConversationReader({ home }), binding: { kind: provider, checkpoint_id: id, execution_location: 'local' } };
}

test('canonical Codex messages stay visible while tool details normalize and reasoning stays private', () => {
  const parsed = parseConversation(records([
    completed(user('检查中文项目')), completed({ type: 'Reasoning', id: 'r', raw_content: 'private reasoning' }),
    completed({ type: 'CommandExecution', id: 'c', command: ['/bin/zsh', '-lc', 'npm test'], aggregated_output: 'passed', exit_code: 0, status: 'completed' }),
    completed({ type: 'FileChange', id: 'f', changes: { 'a.ts': { unified_diff: '+ok' } } }),
    completed(agent('检查完成')), completed(user('# AGENTS.md instructions: secret context'), 't2'),
    { type: 'response_item', payload: { role: 'assistant', type: 'message', content: [{ type: 'output_text', text: 'duplicate raw response' }] } },
    { type: 'event_msg', payload: { type: 'task_complete' } },
  ]), 'codex', id);
  assert.deepEqual(parsed.items.map(i => i.type), ['userMessage', 'commandExecution', 'fileChange', 'agentMessage']);
  assert.equal(parsed.items[1].command, 'npm test'); assert.equal(parsed.items[2].changes[0].diff, '+ok');
  assert.equal(parsed.items.at(-1).text, '检查完成'); assert.equal(parsed.active, false);
  assert.equal(JSON.stringify(parsed).includes('private reasoning'), false);
  assert.equal(parseConversation(records([completed(agent('finished without a lifecycle marker'))]), 'codex', id).active, false);
});

test('legacy Codex calls retain visible questions and late results', () => {
  const p = parseConversation(records([
    { type: 'event_msg', payload: { type: 'user_message', message: 'hello' } },
    { type: 'response_item', payload: { type: 'function_call', call_id: 'c', name: 'exec_command', arguments: '{"cmd":"pwd"}' } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: 'success' } },
    { type: 'response_item', payload: { type: 'function_call', call_id: 'q', name: 'request_user_input', arguments: JSON.stringify({ questions: [{ question: '选择环境？', options: [{ label: '测试' }] }] }) } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'analysis', content: [{ type: 'output_text', text: 'hidden' }] } },
  ]), 'codex', id);
  assert.equal(p.items[1].command, 'pwd'); assert.equal(p.items[1].status, 'completed');
  assert.equal(p.items[1].sequence, 100000); assert.equal(p.items[1].updatedSequence, 200000);
  assert.match(p.items.at(-1).text, /选择环境？\n测试/);
});

test('namespaced asynchronous questions keep their title and text options', () => {
  const parsed = parseConversation(records([{ type: 'response_item', payload: { type: 'function_call', call_id: 'q', name: 'functions.request_user_input_async', arguments: JSON.stringify({ questions: [{ title: '选择环境？', options: ['测试', '生产'] }] }) } }]), 'codex', id);
  assert.equal(parsed.items[0].text, '选择环境？\n测试\n生产');
});

test('Claude follows the current parent chain, combines tool results and excludes sidechains/thinking', () => {
  const p = parseConversation(records([
    claude('u', null, 'user', 'hello'),
    claude('abandoned', 'u', 'assistant', [{ type: 'text', text: 'abandoned answer' }]),
    claude('tool', 'u', 'assistant', [{ type: 'thinking', thinking: 'secret' }, { type: 'tool_use', id: 'bash', name: 'Bash', input: { command: 'pwd' } }]),
    claude('result', 'tool', 'user', [{ type: 'tool_result', tool_use_id: 'bash', content: 'output' }]),
    claude('answer', 'result', 'assistant', [{ type: 'text', text: 'done' }]),
    claude('side', 'answer', 'assistant', 'side agent', { isSidechain: true }),
  ]), 'claude', id);
  assert.deepEqual(p.items.map(i => i.type), ['userMessage', 'commandExecution', 'agentMessage']);
  assert.equal(p.items[1].aggregatedOutput, 'output'); assert.equal(p.items[1].command, 'pwd');
  assert.equal(p.items.at(-1).text, 'done'); assert.equal(JSON.stringify(p).includes('abandoned answer'), false);
});

test('reader pages an exact bound file, ignores partial appends and keeps active state on unchanged polls', async t => {
  const fx = await fixture(t, 'codex', [{ type: 'session_meta', payload: { id } },
    { type: 'event_msg', payload: { type: 'task_started' } }, ...Array.from({ length: 95 }, (_, i) => completed({ ...agent(`answer ${i}`), phase: 'commentary' }, `t${i}`))]);
  const page = await fx.reader.read(fx.binding, { limit: 20 });
  assert.equal(page.items.length, 20); assert.ok(page.next_cursor); assert.equal(page.active, true);
  const all = [...page.items]; let cursor = page.next_cursor;
  while (cursor) { const older = await fx.reader.read(fx.binding, { cursor, limit: 20 }); all.push(...older.items); cursor = older.next_cursor; }
  assert.equal(new Set(all.map(i => i.id)).size, 95);
  const unchanged = await fx.reader.read(fx.binding, { revision: page.revision, limit: 20 });
  assert.equal(unchanged.unchanged, true); assert.equal(unchanged.active, true);
  const pending = JSON.stringify(completed(agent('new reply'), 'new'));
  await appendFile(fx.file, pending);
  assert.equal((await fx.reader.read(fx.binding, { revision: page.revision, limit: 20 })).unchanged, true);
  await appendFile(fx.file, '\n');
  assert.equal((await fx.reader.read(fx.binding)).items.at(-1).text, 'new reply');
  const token = JSON.parse(Buffer.from(page.next_cursor, 'base64url').toString()); token.id = other;
  await assert.rejects(fx.reader.read(fx.binding, { cursor: Buffer.from(JSON.stringify(token)).toString('base64url') }), { code: 'cursor_expired' });
});

test('reader keeps older pages until the file is replaced', async t => {
  const fx = await fixture(t, 'codex', [{ type: 'session_meta', payload: { id } }, ...Array.from({ length: 60 }, (_, i) => completed(agent(`answer ${i}`), `t${i}`))]);
  const head = await fx.reader.read(fx.binding, { limit: 20 });
  const older = await fx.reader.read(fx.binding, { cursor: head.next_cursor, limit: 20 });
  // Appending does not change an older page, so it is answered from memory:
  // blanking those records in place (same file identity) does not show.
  await appendFile(fx.file, JSON.stringify(completed(agent('later'), 'later')) + '\n');
  const handle = await open(fx.file, 'r+'); await handle.write(' '.repeat(2000), 200); await handle.close();
  assert.deepEqual(await fx.reader.read(fx.binding, { cursor: head.next_cursor, limit: 20 }), older);
  // A replaced file has a new identity, so its old cursors expire instead of hitting the cache.
  await rm(fx.file); await writeFile(fx.file, jsonl([{ type: 'session_meta', payload: { id } }, completed(agent('fresh'), 'f')]));
  await assert.rejects(fx.reader.read(fx.binding, { cursor: head.next_cursor, limit: 20 }), { code: 'cursor_expired' });
});

test('Claude pagination preserves ancestors and detects a rewind without changing the file identity', async t => {
  const values = Array.from({ length: 96 }, (_, i) => claude(`m${i}`, i ? `m${i - 1}` : null, i % 2 ? 'assistant' : 'user', `message ${i}`));
  const fx = await fixture(t, 'claude', values);
  const head = await fx.reader.read(fx.binding, { limit: 20 }); let cursor = head.next_cursor; const items = [...head.items];
  while (cursor) { const page = await fx.reader.read(fx.binding, { cursor, limit: 20 }); items.push(...page.items); cursor = page.next_cursor; }
  assert.equal(new Set(items.map(i => i.id)).size, 96);
  await appendFile(fx.file, jsonl([claude('new-branch', 'm20', 'assistant', 'revised answer')]));
  const rewound = await fx.reader.read(fx.binding, { branch: head.branch, revision: head.revision });
  assert.equal(rewound.reset, true); assert.equal(rewound.items.at(-1).text, 'revised answer');
  assert.equal(rewound.items.some(i => i.text === 'message 95'), false);
});

test('Claude compaction context and metadata do not start a new user turn', async t => {
  const values = [claude('u', null, 'user', 'work'),
    claude('done', 'u', 'assistant', 'finished', { message: { content: 'finished', stop_reason: 'end_turn' } }),
    { sessionId: id, uuid: 'boundary', parentUuid: null, logicalParentUuid: 'done', type: 'system', subtype: 'compact_boundary' },
    claude('summary', 'boundary', 'user', 'Previous work summary', { isCompactSummary: true }),
    { type: 'last-prompt', sessionId: id, leafUuid: 'summary' }];
  const fx = await fixture(t, 'claude', values);
  const page = await fx.reader.read(fx.binding);
  assert.equal(page.active, false);
  // The summary is compaction context, not something the user typed.
  assert.equal(page.items.some(item => item.content?.[0]?.text === 'Previous work summary'), false);
  // The conversation before the compaction stays readable.
  assert.deepEqual(page.items.map(item => item.text ?? item.content?.[0]?.text), ['work', 'finished']);
  const cached = await fx.reader.read(fx.binding, { revision: page.revision });
  assert.equal(cached.unchanged, true); assert.equal(cached.active, false);
  await appendFile(fx.file, jsonl([claude('meta', 'summary', 'user', 'Context update', { isMeta: true })]));
  assert.equal((await fx.reader.read(fx.binding)).active, false);
  await appendFile(fx.file, jsonl([claude('next', 'meta', 'user', 'Continue the task')]));
  assert.equal((await fx.reader.read(fx.binding)).active, true);
  await appendFile(fx.file, jsonl([claude('answer', 'next', 'assistant', 'done')]));
  assert.equal((await fx.reader.read(fx.binding)).active, false);
});

test('a Claude local command or an interrupted turn is not a reply still being written', () => {
  const done = claude('done', null, 'assistant', 'finished', { message: { content: 'finished', stop_reason: 'end_turn' } });
  const local = parseConversation(records([done,
    claude('caveat', 'done', 'user', '<local-command-caveat>Caveat: the messages below were generated by the user while running local commands.</local-command-caveat>', { isMeta: true }),
    claude('command', 'caveat', 'user', '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>'),
    claude('stdout', 'command', 'user', '<local-command-stdout>Set model to Opus</local-command-stdout>')]), 'claude', id);
  assert.equal(local.active, false);
  const interrupted = parseConversation(records([claude('ask', null, 'user', 'start a long job'),
    claude('partial', 'ask', 'assistant', [{ type: 'tool_use', id: 'bash', name: 'Bash', input: { command: 'sleep 100' } }]),
    claude('stop', 'partial', 'user', [{ type: 'tool_result', tool_use_id: 'bash', content: 'The user doesn\'t want to proceed with this tool use.', is_error: true },
      { type: 'text', text: '[Request interrupted by user for tool use]' }])]), 'claude', id);
  assert.equal(interrupted.active, false);
  // A prompt command does start a turn: it stays running until the reply.
  const prompt = parseConversation(records([done, claude('review', 'done', 'user', '<command-message>review</command-message>\n<command-name>/review</command-name>')]), 'claude', id);
  assert.equal(prompt.active, true);
});

test('a prompt the idle Claude Code never answered is not reported as running', async t => {
  const fx = await fixture(t, 'claude', [claude('done', null, 'assistant', 'finished', { message: { content: 'finished', stop_reason: 'end_turn' } }),
    claude('ask', 'done', 'user', 'a question left without a reply')]);
  const read = (extra) => fx.reader.read({ ...fx.binding, ...extra });
  assert.equal((await read({})).active, true, 'without the program, the record decides');
  assert.equal((await read({ idle_since: Date.now() })).active, true, 'just went idle: the record may still be catching up');
  const head = await read({ idle_since: Date.now() - 60_000 });
  assert.equal(head.active, false);
  assert.equal((await read({ idle_since: Date.now() - 60_000, revision: head.revision })).active, false, 'unchanged answers agree');
  // A call waiting on its result is a running turn whatever the status says.
  await appendFile(fx.file, jsonl([claude('call', 'ask', 'assistant', [{ type: 'tool_use', id: 'bash', name: 'Bash', input: { command: 'make' } }])]));
  assert.equal((await read({ idle_since: Date.now() - 60_000 })).active, true);
});

test('a compacted Claude conversation pages into what it summarized, across a giant record', async t => {
  const values = [claude('u', null, 'user', 'before compaction'),
    claude('done', 'u', 'assistant', [{ type: 'text', text: 'answer before compaction' }], { message: { content: [{ type: 'text', text: 'answer before compaction' }], stop_reason: 'end_turn' } }),
    { type: 'attachment', sessionId: id, payload: 'x'.repeat(5 * 1024 * 1024) },
    { sessionId: id, uuid: 'boundary', parentUuid: null, logicalParentUuid: 'done', type: 'system', subtype: 'compact_boundary' },
    claude('summary', 'boundary', 'user', 'Previous work summary', { isCompactSummary: true }),
    claude('after', 'summary', 'user', 'after compaction')];
  const fx = await fixture(t, 'claude', values);
  const head = await fx.reader.read(fx.binding);
  assert.deepEqual(head.items.map(item => item.content?.[0]?.text), ['after compaction']);
  assert.ok(head.next_cursor);
  const older = await fx.reader.read(fx.binding, { cursor: head.next_cursor });
  assert.deepEqual(older.items.map(item => item.text ?? item.content?.[0]?.text), ['before compaction', 'answer before compaction']);
});

test('reader crosses giant records without losing preceding text', async t => {
  const fx = await fixture(t, 'codex', [{ type: 'session_meta', payload: { id } }, completed(agent('before'), 'before'),
    { type: 'response_item', payload: { type: 'function_call_output', output: 'x'.repeat(5 * 1024 * 1024) } }, completed(agent('after'), 'after')]);
  const head = await fx.reader.read(fx.binding); const older = await fx.reader.read(fx.binding, { cursor: head.next_cursor });
  assert.equal(head.items.at(-1).text, 'after'); assert.equal(older.items.find(i => i.text === 'before')?.text, 'before');
});

test('reader rejects identity mismatch and never follows symlinks or remote bindings', async t => {
  const fx = await fixture(t, 'codex', [{ type: 'session_meta', payload: { id: other } }, completed(agent('wrong'))]);
  await assert.rejects(fx.reader.read(fx.binding), { code: 'conversation_identity' });
  await rm(fx.file); const outside = join(fx.home, 'outside.jsonl'); await writeFile(outside, jsonl([{ type: 'session_meta', payload: { id } }, completed(agent('outside'))]));
  await symlink(outside, fx.file);
  assert.equal((await fx.reader.read(fx.binding)).available, false);
  assert.equal((await fx.reader.read({ ...fx.binding, execution_location: 'remote' })).available, false);
  assert.equal((await fx.reader.read({ ...fx.binding, checkpoint_id: '../escape' })).available, false);
  assert.equal(localConversationSource('wss://example.com'), false); assert.equal(localConversationSource('ws://127.0.0.1:4399'), true);
});

test('a reader that parses only appended lines answers exactly like a fresh read', async t => {
  for (const provider of ['codex', 'claude']) {
    let n = 0;
    const next = () => {
      const i = ++n, pad = 'x'.repeat((i % 7) * 60);
      return provider === 'codex'
        ? (i % 9 === 0 ? { type: 'event_msg', payload: { type: 'task_complete' } } : completed({ ...agent(`answer ${i} ${pad}`), id: `a${i}`, phase: i % 4 ? 'commentary' : 'final' }, `t${i}`))
        : claude(`m${i}`, `m${i - 1}`, i % 2 ? 'assistant' : 'user', `message ${i} ${pad}`);
    };
    const first = provider === 'codex' ? { type: 'session_meta', payload: { id } } : claude('m0', null, 'user', 'start');
    const fx = await fixture(t, provider, [first, ...Array.from({ length: 12 }, next)]);
    // A small window makes appends push records out of it, as a long transcript does.
    const window = 6000, key = `${provider}:${id}`;
    const cached = new TerminalConversationReader({ home: fx.home, window });
    let extended = 0;
    const extend = cached.extendTail.bind(cached);
    cached.extendTail = async (...args) => { const records = await extend(...args); if (records) extended++; return records; };
    const same = async (label, params = {}) => {
      const fresh = new TerminalConversationReader({ home: fx.home, window });
      for (const limit of [20, 80]) {
        const expected = await fresh.read(fx.binding, { ...params, limit });
        assert.deepEqual(await cached.read(fx.binding, { ...params, limit }), expected, `${provider}, ${label}, limit ${limit}`);
      }
    };
    await same('first read');
    for (let round = 0; round < 8; round++) { await appendFile(fx.file, jsonl(Array.from({ length: 4 }, next))); await same(`append ${round}`); }
    assert.ok(extended >= 8, `${provider}: appends were parsed incrementally (${extended})`);
    assert.ok(cached.tails.get(key).records[0].offset >= (await stat(fx.file)).size - window, 'records that left the window are dropped');
    // A line still being written waits for its newline.
    const partial = JSON.stringify(next());
    await appendFile(fx.file, partial.slice(0, 25)); await same('partial last line');
    await appendFile(fx.file, partial.slice(25)); await same('partial line without its newline');
    await appendFile(fx.file, '\n' + jsonl([next()])); await same('completed line');
    // Cut back and grown past where the cache stopped: the bytes there differ, so it reads afresh.
    const size = (await stat(fx.file)).size;
    await truncate(fx.file, Math.floor(size / 2)); await appendFile(fx.file, '\n' + jsonl(Array.from({ length: 40 }, next)));
    assert.ok((await stat(fx.file)).size > size);
    await same('truncated and regrown');
    await truncate(fx.file, Math.floor(size / 3)); await same('truncated');
    await appendFile(fx.file, '\n' + jsonl(Array.from({ length: 3 }, next))); await same('appended after truncation');
    // Rotated: a new file under the same name.
    const replacement = fx.file + '.new';
    await writeFile(replacement, jsonl([first, ...Array.from({ length: 6 }, next)])); await rename(replacement, fx.file);
    await same('rotated');
    await appendFile(fx.file, jsonl([next()])); await same('appended after rotation');
  }
});

test('concurrent reads of a growing transcript never duplicate records', async t => {
  const fx = await fixture(t, 'codex', [{ type: 'session_meta', payload: { id } }, ...Array.from({ length: 10 }, (_, i) => completed({ ...agent(`answer ${i}`), id: `a${i}` }, `t${i}`))]);
  const cached = new TerminalConversationReader({ home: fx.home });
  await cached.read(fx.binding);
  for (let round = 0; round < 5; round++) {
    await appendFile(fx.file, jsonl(Array.from({ length: 3 }, (_, i) => completed({ ...agent(`more ${round}.${i}`), id: `b${round}.${i}` }, `r${round}.${i}`))));
    const pages = await Promise.all(Array.from({ length: 4 }, (_, i) => cached.read(fx.binding, { limit: 20 + i })));
    const fresh = new TerminalConversationReader({ home: fx.home });
    for (const [i, page] of pages.entries()) assert.deepEqual(page, await fresh.read(fx.binding, { limit: 20 + i }), `round ${round}, limit ${20 + i}`);
  }
});

test('a transcript grown by more than a window is read afresh, not parsed from where the cache stopped', async t => {
  const line = i => completed({ ...agent(`answer ${i} ${'y'.repeat(300)}`), id: `a${i}` }, `t${i}`);
  const fx = await fixture(t, 'codex', [{ type: 'session_meta', payload: { id } }, ...Array.from({ length: 10 }, (_, i) => line(i))]);
  const window = 8000, cached = new TerminalConversationReader({ home: fx.home, window });
  const results = []; const extend = cached.extendTail.bind(cached);
  cached.extendTail = async (...args) => { const records = await extend(...args); results.push(records ? records.length : null); return records; };
  await cached.read(fx.binding);
  await appendFile(fx.file, jsonl([line(10)]));
  await cached.read(fx.binding);
  assert.ok(results.at(-1) > 0, 'a small append is parsed incrementally');
  await appendFile(fx.file, jsonl(Array.from({ length: 60 }, (_, i) => line(100 + i))));
  const page = await cached.read(fx.binding);
  assert.equal(results.at(-1), null, 'more than a window behind: the cached tail is not extended');
  assert.deepEqual(page, await new TerminalConversationReader({ home: fx.home, window }).read(fx.binding));
  assert.ok(cached.tails.get(`codex:${id}`).records[0].offset >= (await stat(fx.file)).size - window, 'the fresh window replaced the cache');
  await appendFile(fx.file, jsonl([line(200)]));
  assert.deepEqual(await cached.read(fx.binding), await new TerminalConversationReader({ home: fx.home, window }).read(fx.binding));
  assert.ok(results.at(-1) > 0, 'and the next append extends it again');
});

test('a summary names the newest question and final reply without the conversation', async t => {
  const long = 'x'.repeat(2000);
  const { reader, binding, file } = await fixture(t, 'codex', [
    { type: 'session_meta', payload: { id } },
    ...Array.from({ length: 10 }, (_, i) => [completed({ ...user(`q${i}`), id: `u${i}` }, `t${i}`), completed({ ...agent(long), id: `a${i}` }, `t${i}`)]).flat(),
    { type: 'event_msg', payload: { type: 'task_complete' } },
  ]);
  const whole = await reader.read(binding, { limit: 80 });
  const summary = await reader.read(binding, { limit: 80, summary: true });
  assert.equal(summary.summary, true); assert.equal(summary.revision, whole.revision); assert.equal(summary.active, false);
  assert.deepEqual(summary.items.map(item => item.id), ['t9:u9', 't9:a9']);
  assert.equal(summary.items[0].content, undefined); assert.equal(summary.items[1].text.length, 500); assert.equal(summary.items[1].phase, 'final');
  assert.ok(JSON.stringify(summary).length < JSON.stringify(whole).length / 5);
  const same = await reader.read(binding, { limit: 80, summary: true, revision: summary.revision, branch: summary.branch });
  assert.equal(same.unchanged, true); assert.equal(same.summary, true); assert.equal(same.items, undefined);
  await appendFile(file, jsonl([completed({ ...user('next'), id: 'u10' }, 't10')]));
  const next = await reader.read(binding, { limit: 80, summary: true, revision: summary.revision, branch: summary.branch });
  assert.deepEqual(next.items.map(item => item.id), ['t9:a9', 't10:u10']);
});

test('a delta holds only the items changed since a known revision, and every id in order', async t => {
  const { reader, binding, file } = await fixture(t, 'codex', [
    { type: 'session_meta', payload: { id } },
    completed({ ...user('one'), id: 'u1' }), completed({ ...agent('first'), id: 'a1' }),
    { type: 'response_item', payload: { type: 'function_call', call_id: 'c', name: 'exec_command', arguments: '{"cmd":"pwd"}' } },
  ]);
  const first = await reader.read(binding, { limit: 80 });
  await appendFile(file, jsonl([completed({ ...user('two'), id: 'u2' }, 't2')]));
  const asked = { limit: 80, delta: true, revision: first.revision, branch: first.branch };
  const delta = await reader.read(binding, asked), whole = await reader.read(binding, { limit: 80 });
  assert.equal(delta.delta, true); assert.equal(delta.revision, whole.revision);
  assert.deepEqual(delta.item_ids, whole.items.map(item => item.id));
  const merged = new Map([...first.items, ...delta.items].map(item => [item.id, item]));
  assert.deepEqual(delta.item_ids.map(key => merged.get(key)), whole.items);
  assert.ok(delta.items.length < whole.items.length);
  // A revision this gateway does not remember, or a client that did not ask, gets the whole head.
  const unknown = await reader.read(binding, { ...asked, revision: 'unknown' });
  assert.equal(unknown.delta, undefined); assert.deepEqual(unknown.items, whole.items);
  const plain = await reader.read(binding, { ...asked, delta: undefined });
  assert.equal(plain.delta, undefined); assert.deepEqual(plain.items, whole.items);
});

test('the folders an agent worked in come latest first, from its record', async (t) => {
  const { recentFolders } = await import('../src/hub/terminal-conversation.mjs');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'panecast-folders-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'session.jsonl');
  const line = (cwd, at) => JSON.stringify({ type: 'assistant', cwd, timestamp: new Date(at).toISOString(), message: { content: [] } });
  await writeFile(file, [line('/p', 1), line('/p/a', 2), line('/p', 3), line('/p/b', 4), JSON.stringify({ type: 'turn_context', payload: { cwd: '/p/codex' }, timestamp: new Date(5).toISOString() }), 'not json'].join('\n'));
  assert.deepEqual((await recentFolders(file)).map((f) => f.path), ['/p/codex', '/p/b', '/p', '/p/a']);
  assert.deepEqual(await recentFolders(join(dir, 'missing.jsonl')), []);
});

import { RpcCallError } from '../../protocol/connection';
import type { PushFrame } from '../../protocol/frames';
import { plainTerminalRows } from '../../terminal/textTools';
import type { AgentItem } from '../sourceStore';
import { TerminalSession, type RpcChannel } from '../terminalSession';

// Terminals whose scrollback ends at the screen, though their session record
// goes back further: cmux 2 terminals restored after the app restarted, and
// full-screen programs on gateways that cannot report the screen mode.

const reply = (n: number): AgentItem => ({ id: `item-${n}`, type: 'agentMessage', text: `reply number ${n} with some words`, sequence: n });
const page = (from: number, to: number, cursor: string | null) => ({ available: true, provider: 'claude', conversation_id: 'c', generation: 'g',
  revision: `r${to}`, active: false, items: Array.from({ length: to - from }, (_, i) => reply(from + i)), next_cursor: cursor });
const SCREEN = ['⏺ reply number 98 with some words', '', '⏺ reply number 99 with some words', '❯ ', '  status'];
const EMPTY = { rows: [], next_cursor: null, anchor_rows: SCREEN };

type Answers = {
  replay?: () => unknown;
  history?: (params: Record<string, unknown>) => unknown;
  record?: (params: Record<string, unknown>) => unknown;
};

function fixture(answers: Answers = {}) {
  let listener: (frame: PushFrame) => void = () => {};
  const call = jest.fn(async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    // Gateways before cmux 2 support (CLI 0.1.20 and older) do not know terminal.replay for cmux 2 terminals.
    if (method === 'terminal.replay') { if (answers.replay) return answers.replay(); throw new RpcCallError('method_not_found', '这个终端来源不支持此操作'); }
    if (method === 'surface.history') return (answers.history ?? (() => EMPTY))(params);
    if (method === 'terminal.conversation') return (answers.record ?? (() => ({ available: false, provider: 'terminal' })))(params);
    return {};
  });
  const channel: RpcChannel = { isOpen: true, call: call as RpcChannel['call'], onPush: (fn) => { listener = fn; return () => {}; }, onStatus: () => () => {} };
  const session = new TerminalSession(channel);
  session.setTarget({ workspaceId: 'w', surfaceId: 's' });
  listener({ type: 'screen.full', surfaceId: 's', rev: 1, rows: SCREEN, cols: 100, rowsCount: SCREEN.length, cursor: { x: 0, y: 0 } });
  return { session, call };
}
const calls = (call: jest.Mock, method: string) => call.mock.calls.filter(([m]) => m === method);
const plain = (rows: readonly string[]) => plainTerminalRows(rows).filter(Boolean);
/** Lets the mocked gateway's answers (and what they start) settle. */
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

it('reads the session record above the screen when the scrollback ends there', async () => {
  const { session, call } = fixture({ record: (params) => params.cursor === 'p1' ? page(0, 20, null) : page(20, 100, 'p1') });
  await session.inspectScrollMode();
  session.prepareHistory();
  await settle();
  // Read ahead, so browsing shows the record at once.
  expect(session.getState()).toMatchObject({ applicationScroll: null, sessionRecord: true });
  session.startBrowsing();
  await session.loadOlder();
  let browse = session.getState().browse!;
  expect(browse).toMatchObject({ kind: 'application', frozenRows: SCREEN, loading: false, error: null });
  // Items 98 and 99 are on screen; the record meets it without repeating them.
  const first = plain(browse.olderRows);
  expect(first.at(-1)).toBe('⏺ reply number 97 with some words');
  expect(first).toHaveLength(78);
  await session.loadOlder();
  await session.loadOlder();
  browse = session.getState().browse!;
  const all = plain(browse.olderRows);
  expect(all).toHaveLength(98);
  expect(all[0]).toBe('⏺ reply number 0 with some words');
  expect(browse).toMatchObject({ kind: 'application', exhausted: true, error: null });
  expect(calls(call, 'terminal.conversation').at(-1)?.[1]).toMatchObject({ cursor: 'p1' });
  // Reading the record sends nothing to the terminal.
  expect(call.mock.calls.some(([m]) => ['terminal.scroll', 'surface.send_text', 'surface.send_key', 'surface.input', 'surface.focus'].includes(m))).toBe(false);
  // Back on the live screen, the next browse starts from the terminal's own scrollback again.
  session.resumeLive();
  expect(session.getState().browse).toBeNull();
  session.startBrowsing();
  await session.loadOlder();
  expect(session.getState().browse).toMatchObject({ kind: 'application' });
  expect(calls(call, 'surface.history').length).toBeGreaterThanOrEqual(2);
  session.dispose();
});

it('switches to the record for a full-screen program the gateway reports without mouse reporting', async () => {
  const { session } = fixture({
    replay: () => ({ render_grid: { active_screen: 'alternate', columns: 100, rows: 5, modes: [] } }),
    record: () => page(0, 100, null),
  });
  await session.inspectScrollMode();
  expect(session.getState().applicationScroll).toBeNull();
  session.startBrowsing();
  await session.loadOlder();
  expect(session.getState().browse).toMatchObject({ kind: 'application', error: null });
  expect(plain(session.getState().browse!.olderRows).at(-1)).toBe('⏺ reply number 97 with some words');
  session.dispose();
});

it('keeps the scrollback a terminal has, and offers the record at its start', async () => {
  const { session } = fixture({
    history: () => ({ rows: ['$ make', 'built'], next_cursor: null, anchor_rows: SCREEN }),
    record: () => page(0, 100, null),
  });
  await session.inspectScrollMode();
  session.prepareHistory();
  await settle();
  session.startBrowsing();
  await session.loadOlder();
  expect(session.getState().browse).toMatchObject({ olderRows: ['$ make', 'built'], exhausted: true, error: null });
  expect(session.getState().browse!.kind).toBeUndefined();
  expect(session.getState().sessionRecord).toBe(true);
  await session.browseRecord();
  const browse = session.getState().browse!;
  expect(browse).toMatchObject({ kind: 'application', frozenRows: SCREEN, loading: false });
  expect(plain(browse.olderRows).at(-1)).toBe('⏺ reply number 97 with some words');
  session.dispose();
});

it('stays on the screen without a record, and does not ask for one again at once', async () => {
  const { session, call } = fixture();
  await session.inspectScrollMode();
  session.prepareHistory();
  await settle();
  expect(session.getState().sessionRecord).toBe(false);
  session.startBrowsing();
  await session.loadOlder();
  expect(session.getState().browse).toMatchObject({ olderRows: [], exhausted: true, error: null, frozenRows: SCREEN });
  expect(session.getState().browse!.kind).toBeUndefined();
  session.resumeLive();
  session.startBrowsing();
  await session.loadOlder();
  expect(calls(call, 'terminal.conversation')).toHaveLength(1);
  // A record without items is no history either.
  const empty = fixture({ record: () => ({ ...page(0, 0, null), items: [] }) });
  await empty.session.inspectScrollMode();
  empty.session.startBrowsing();
  await empty.session.loadOlder();
  expect(empty.session.getState()).toMatchObject({ sessionRecord: false });
  expect(empty.session.getState().browse).toMatchObject({ olderRows: [], exhausted: true });
  expect(empty.session.getState().browse!.kind).toBeUndefined();
  empty.session.dispose();
  session.dispose();
});

it('does not report a seam error for an empty last page when the screen moved since', async () => {
  const { session } = fixture({ history: () => ({ rows: [], next_cursor: null, anchor_rows: ['something else', 'entirely'] }) });
  await session.inspectScrollMode();
  session.startBrowsing();
  await session.loadOlder();
  expect(session.getState().browse).toMatchObject({ olderRows: [], exhausted: true, error: null, frozenRows: SCREEN });
  session.dispose();
});

it('leaves terminals with long scrollback alone', async () => {
  const { session, call } = fixture({
    history: (params) => params.cursor ? { rows: ['older 1', 'older 2'], next_cursor: null } : { rows: ['old 1', 'old 2'], next_cursor: 'h1', anchor_rows: SCREEN },
    record: () => page(0, 100, null),
  });
  await session.inspectScrollMode();
  session.prepareHistory();
  await settle();
  session.startBrowsing();
  await session.loadOlder();
  // The read ahead already joined the second page.
  expect(session.getState().browse).toMatchObject({ olderRows: ['older 1', 'older 2', 'old 1', 'old 2'], error: null });
  expect(session.getState().browse!.kind).toBeUndefined();
  expect(calls(call, 'terminal.conversation')).toHaveLength(0);
  session.dispose();
});

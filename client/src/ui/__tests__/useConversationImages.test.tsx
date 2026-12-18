import { act } from 'react';

import type { ConnectionStatus } from '../../protocol/connection';
import type { Machine } from '../../state/appStore';
import { useConversationImages, type ConversationImages } from '../useConversationImages';

let dom: { window: Window & typeof globalThis };
let root: { render(children: React.ReactNode): void; unmount(): void };
let seen: ConversationImages[] = [];

beforeAll(() => {
  const { JSDOM } = jest.requireActual('jsdom');
  dom = new JSDOM('<!doctype html><html><body></body></html>');
  for (const key of ['window', 'document', 'navigator', 'HTMLElement']) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: (dom.window as unknown as Record<string, unknown>)[key] });
  }
});
beforeEach(() => {
  jest.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = jest.requireActual('react-dom/client').createRoot(container);
  seen = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  jest.useRealTimers();
});
afterAll(() => dom.window.close());

const head = (images: string[], active = false) => ({
  available: true, conversation_id: 'c', name: 'Codex', active,
  items: [{ id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'look' }] },
    { id: 'x', type: 'commandExecution', tool: 'exec', text: '[图片]', images: images.map((path) => ({ path, mime_type: 'image/png' })) }],
});

function machineWith(readHead: jest.Mock): Machine {
  const status: ConnectionStatus = { state: 'open' };
  return { channel: { isOpen: true, status, call: jest.fn(), onPush: () => () => {}, onStatus: () => () => {} }, terminalRepository: { readHead } } as unknown as Machine;
}
function Probe({ machine, enabled }: { machine: Machine; enabled: boolean }) {
  seen.push(useConversationImages(machine, { workspaceId: 'w', surfaceId: 's' }, enabled));
  return null;
}
const last = () => seen.at(-1)!;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

it('offers the latest turn\'s images of the terminal\'s conversation, and follows new ones', async () => {
  const readHead = jest.fn().mockResolvedValueOnce(head(['/a.png'], true)).mockResolvedValue(head(['/a.png', '/b.png']));
  const machine = machineWith(readHead);
  await act(async () => root.render(<Probe machine={machine} enabled />));
  await flush();
  expect(readHead).toHaveBeenCalledWith({ workspaceId: 'w', surfaceId: 's' });
  expect(last()).toMatchObject({ label: 'Codex', images: [{ path: '/a.png' }] });
  // Working: read again within a few seconds.
  await act(async () => { jest.advanceTimersByTime(3000); });
  await flush();
  expect(last().images.map((image) => image.path)).toEqual(['/a.png', '/b.png']);
});

it('reads nothing while off, and drops the images when turned off', async () => {
  const readHead = jest.fn().mockResolvedValue(head(['/a.png']));
  const machine = machineWith(readHead);
  await act(async () => root.render(<Probe machine={machine} enabled={false} />));
  await flush();
  expect(readHead).not.toHaveBeenCalled();
  await act(async () => root.render(<Probe machine={machine} enabled />));
  await flush();
  expect(last().images).toHaveLength(1);
  await act(async () => root.render(<Probe machine={machine} enabled={false} />));
  expect(last().images).toHaveLength(0);
});

it('waits a minute before asking again about a terminal with no conversation', async () => {
  const readHead = jest.fn().mockResolvedValue({ available: false });
  const machine = machineWith(readHead);
  await act(async () => root.render(<Probe machine={machine} enabled />));
  await flush();
  expect(last().images).toEqual([]);
  await act(async () => { jest.advanceTimersByTime(30_000); });
  expect(readHead).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(30_000); });
  await flush();
  expect(readHead).toHaveBeenCalledTimes(2);
});

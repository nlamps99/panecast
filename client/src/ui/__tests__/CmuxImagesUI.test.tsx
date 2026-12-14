import { act, type ReactNode } from 'react';

import type { ConnectionStatus } from '../../protocol/connection';
import type { PushFrame } from '../../protocol/frames';
import { ProjectFileSource, RemoteFilesStore, type Puller } from '../../session/remoteFiles';
import type { RpcChannel } from '../../session/terminalSession';
import { AgentMessage } from '../AgentConversationItem';
import { RemoteFileList } from '../RemoteFileList';
import { CmuxSurfacePreview, TerminalImageContext, type TerminalImageContextValue } from '../RemoteImage';

type MockProps = {
  children?: ReactNode | ((state: object) => ReactNode);
  onPress?: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  testID?: string;
  source?: { uri?: string };
  visible?: boolean;
};

jest.mock('react-native', () => {
  const React = jest.requireActual('react') as typeof import('react');
  const renderChildren = (children: MockProps['children']) =>
    (typeof children === 'function' ? children({ pressed: false, hovered: false }) : children) as ReactNode;
  const View = ({ children, testID, accessibilityLabel }: MockProps) =>
    React.createElement('div', { 'data-testid': testID, 'aria-label': accessibilityLabel }, renderChildren(children));
  const Pressable = ({ children, onPress, disabled, accessibilityLabel, accessibilityRole, testID }: MockProps) =>
    React.createElement('button', { onClick: onPress, disabled, 'aria-label': accessibilityLabel, role: accessibilityRole, 'data-testid': testID }, renderChildren(children));
  const Image = Object.assign(
    ({ source, testID }: MockProps) => React.createElement('img', { src: source?.uri, 'data-testid': testID }),
    { getSize: (_uri: string, ok: (w: number, h: number) => void) => ok(400, 300) },
  );
  const Modal = ({ children, visible }: MockProps) => (visible ? React.createElement('div', { role: 'dialog' }, renderChildren(children)) : null);
  return {
    View,
    ScrollView: View,
    Text: View,
    ActivityIndicator: () => null,
    Pressable,
    Image,
    Modal,
    Platform: { OS: 'ios' },
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1, absoluteFill: {} },
  };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../platform/pullFile', () => ({ pullData: jest.fn(), pullLink: jest.fn() }));
jest.mock('../../platform/clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('../../platform/desktop', () => ({ desktopBridge: () => null }));
jest.mock('../Icon', () => ({ Icon: () => null }));
jest.mock('../../state/hooks', () => {
  const React = jest.requireActual('react') as typeof import('react');
  return {
    useStore: <T,>(store: { subscribe: (l: () => void) => () => void; getState: () => T }) =>
      React.useSyncExternalStore(store.subscribe.bind(store), store.getState.bind(store), store.getState.bind(store)),
  };
});
jest.mock('../../state/appearance', () => ({
  startupAppearance: () => ({ theme: 'tokyo-night', chatScale: 1 }),
  useAppearance: () => ({ theme: 'tokyo-night', chatScale: 1 }),
}));

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class FakeChannel implements RpcChannel {
  isOpen = true;
  calls: { method: string; params: Record<string, unknown> }[] = [];
  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    if (method === 'project.list') {
      return { root: '/Users/me/app', path: '', entries: [{ name: '图表.png', directory: false, size: 68 }], truncated: false } as T;
    }
    if (method === 'project.read') {
      const name = String(params.path ?? '').split('/').pop() || 'img.png';
      return { name, mime_type: 'image/png', size: 68, data_base64: PNG_BASE64 } as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  onPush(_listener: (frame: PushFrame) => void) { return () => {}; }
  onStatus(listener: (status: ConnectionStatus) => void) { listener({ state: 'open' }); return () => {}; }
}

const noopPuller: Puller = { link: async () => 'ok', data: async () => 'ok' };

let dom: { window: Window & typeof globalThis };
let container: HTMLDivElement;
type Root = { render(children: ReactNode): void; unmount(): void };
let root: Root;

beforeAll(() => {
  const { JSDOM } = jest.requireActual('jsdom');
  dom = new JSDOM('<!doctype html><html><body></body></html>');
  for (const key of ['window', 'document', 'navigator', 'HTMLElement']) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: (dom.window as unknown as Record<string, unknown>)[key] });
  }
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = jest.requireActual('react-dom/client').createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

afterAll(() => dom.window.close());

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('mobile cmux image views', () => {
  it('renders conversation images inside AgentMessage instead of bare [图片] text', async () => {
    const channel = new FakeChannel();
    const opened: string[] = [];
    const ctx: TerminalImageContextValue = {
      channel,
      target: { workspaceId: 'ws-1', surfaceId: 's-1' },
      fallbackSurfaceId: 's-1',
      windowId: null,
      shared: false,
      connected: true,
      openPath: (path) => opened.push(path),
      openUri: (uri) => opened.push(uri),
      openSnapshot: () => opened.push('snapshot'),
    };

    await act(async () => {
      root.render(
        <TerminalImageContext.Provider value={ctx}>
          <AgentMessage
            item={{
              id: 'u1',
              type: 'userMessage',
              content: [{ type: 'text', text: '[图片]' }],
              images: [{ path: '/tmp/pasted.png', mimeType: 'image/png' }],
            }}
            bubble
          />
        </TerminalImageContext.Provider>,
      );
    });
    await flush();

    const button = container.querySelector<HTMLButtonElement>('[data-testid="conversation-image-pasted.png"]');
    expect(button).not.toBeNull();
    expect(container.textContent).not.toContain('[图片]');
    const img = container.querySelector('img');
    expect(img?.getAttribute('src')).toBe(`data:image/png;base64,${PNG_BASE64}`);
    await act(async () => { button!.click(); });
    expect(opened).toEqual(['/tmp/pasted.png']);
  });

  it('renders a cmux filePreview image surface directly in the terminal pane', async () => {
    const channel = new FakeChannel();
    await act(async () => {
      root.render(
        <CmuxSurfacePreview
          surface={{ id: 's-img', title: 'mockup.png', index: 0, focused: true, type: 'filepreview', filePath: '/Users/me/mockup.png' }}
          channel={channel}
          target={{ workspaceId: 'ws-1', surfaceId: 's-img' }}
          fallbackSurfaceId="s-term"
          windowId="win-1"
          shared={false}
          connected
          onOpenLightbox={() => {}}
        />,
      );
    });
    await flush();

    expect(container.querySelector('button[aria-label="全屏查看 mockup.png"]')).not.toBeNull();
    expect(channel.calls).toContainEqual({
      method: 'project.read',
      params: { workspace_id: 'ws-1', surface_id: 's-term', path: '/Users/me/mockup.png' },
    });
  });

  it('previews an image inline when tapped in RemoteFileList', async () => {
    const channel = new FakeChannel();
    const store = new RemoteFilesStore(new ProjectFileSource(channel, { workspaceId: 'ws-1', surfaceId: 's-1' }), noopPuller);
    await store.open('');

    await act(async () => { root.render(<RemoteFileList store={store} />); });
    const rowButton = container.querySelector<HTMLButtonElement>('button[aria-label="取回 图表.png"]');
    expect(rowButton).not.toBeNull();
    await act(async () => { rowButton!.click(); });
    await flush();

    const img = container.querySelector('img[data-testid="remote-file-image-preview"]');
    expect(img?.getAttribute('src')).toBe(`data:image/png;base64,${PNG_BASE64}`);
    expect(container.querySelector('button[aria-label="返回文件列表"]')).not.toBeNull();
  });
});

import { act, createRef, type ReactNode } from 'react';

import type { TerminalInputHandle } from '../../../modules/terminal-input';
import type { TerminalSession } from '../../session/terminalSession';
import { AgentMessage, AgentToolsSummary } from '../AgentConversationItem';
import { InputBar } from '../InputBar';
import { isDiffBlock, MarkdownLite } from '../MarkdownLite';
import { NavRow, Section } from '../settings/Section';
import { TabBar } from '../TabBar';

let mockKeyboard = false;
const mockClipboard = jest.fn(async (_text: string) => true);

jest.mock('react-native', () => {
  const React = jest.requireActual('react') as typeof import('react');
  const renderChildren = (children: ReactNode | ((state: object) => ReactNode)) =>
    (typeof children === 'function' ? children({ pressed: false }) : children) as ReactNode;
  const View = ({ children, testID, accessibilityLabel }: { children?: ReactNode; testID?: string; accessibilityLabel?: string }) =>
    React.createElement('div', { 'data-testid': testID, 'aria-label': accessibilityLabel }, renderChildren(children));
  const Pressable = ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityRole,
    testID,
  }: {
    children?: ReactNode | ((state: object) => ReactNode);
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    testID?: string;
  }) =>
    React.createElement(
      'button',
      { onClick: onPress, disabled, 'aria-label': accessibilityLabel, role: accessibilityRole, 'data-testid': testID },
      renderChildren(children),
    );
  return {
    View,
    Text: View,
    ScrollView: View,
    ActivityIndicator: () => null,
    Pressable,
    ActionSheetIOS: { showActionSheetWithOptions: jest.fn() },
    Platform: { OS: 'ios' },
    StyleSheet: {
      create: (v: unknown) => v,
      flatten: (s: unknown) => (Array.isArray(s) ? Object.assign({}, ...s.filter(Boolean)) : s || {}),
      hairlineWidth: 1,
      absoluteFill: {},
    },
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../platform/pullFile', () => ({ pullData: jest.fn(), pullLink: jest.fn() }));
jest.mock('../Icon', () => ({ Icon: () => null }));
jest.mock('expo-haptics', () => ({
  impactAsync: async () => undefined,
  selectionAsync: async () => undefined,
  ImpactFeedbackStyle: { Light: 'light' },
}));
jest.mock('../../../modules/terminal-input', () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  TerminalInputView: require('../../../modules/terminal-input/src/TerminalInputView.web').default,
}));
jest.mock('../../platform/desktop', () => ({ desktopBridge: () => null, desktopOnWindows: () => false }));
jest.mock('../../platform/clipboard', () => ({ setStringAsync: (t: string) => mockClipboard(t) }));
jest.mock('../../platform/alert', () => ({ Alert: { alert: jest.fn() } }));
jest.mock('../../input/attachImage', () => ({}));
jest.mock('../../state/appearance', () => ({
  startupAppearance: () => ({ theme: 'tokyo-night', chatScale: 1 }),
  useAppearance: () => ({ theme: 'tokyo-night', chatScale: 1 }),
}));
const mockMachine = {
  channel: { isOpen: true, onStatus: () => () => {} },
  computer: { id: 'agent-ux-test' },
};
const mockConnStatus = { state: 'open' as const };
jest.mock('../../state/hooks', () => ({
  useMachine: () => mockMachine,
  useConnectionStatus: () => mockConnStatus,
}));
jest.mock('../KeyBar', () => ({
  KeyBar: () => 'PHONE_KEYS',
  useKeyboardProfileEditor: () => ({ button: 'PHONE_PROFILE', editor: null }),
}));
jest.mock('../useKeyboardVisible', () => ({ useKeyboardVisible: () => mockKeyboard }));
jest.mock('../InputLibrarySheet', () => ({ InputLibrarySheet: () => null }));
jest.mock('../ExpandedComposer', () => ({ ExpandedComposer: () => null }));
jest.mock('../Sheet', () => ({
  useSheet: () => ({ visible: false, open: jest.fn(), close: (then?: () => void) => then?.(), onClosed: jest.fn() }),
}));

let dom: { window: Window & typeof globalThis };
let container: HTMLDivElement;
type Root = { render(children: ReactNode): void; unmount(): void };
let root: Root;

beforeAll(() => {
  const { JSDOM } = jest.requireActual('jsdom');
  dom = new JSDOM('<!doctype html><html><body></body></html>');
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLTextAreaElement', 'KeyboardEvent']) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: (dom.window as unknown as Record<string, unknown>)[key],
    });
  }
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockKeyboard = false;
  mockClipboard.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = jest.requireActual('react-dom/client').createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

afterAll(() => dom.window.close());

describe('cmux 2.0 native Agent chat and floating capsule composer', () => {
  it('renders clean user bubbles without header noise, formatted Markdown prose with code copy, and single-line tool pills', async () => {
    let toggled = 0;
    await act(async () => {
      root.render(
        <>
          <AgentMessage
            item={{ id: 'u1', type: 'userMessage', content: [{ type: 'text', text: '优化一下手机端对话框' }] }}
            bubble
          />
          <AgentToolsSummary
            group={{
              kind: 'tools',
              key: 'g1',
              expanded: false,
              items: [
                { id: 't1', type: 'commandExecution', command: 'npm test', status: 'completed' },
                { id: 't2', type: 'fileChange', text: 'src/ui/InputBar.tsx', status: 'completed' },
              ],
            }}
            onToggle={() => { toggled++; }}
          />
          <AgentMessage
            item={{
              id: 'a1',
              type: 'agentMessage',
              text: '### 升级要点\n已改为 **无边框排版**：\n```ts\nconst clean = true;\n```',
            }}
            agentLabel="Claude"
            bubble
          />
        </>,
      );
    });

    expect(container.textContent).toContain('优化一下手机端对话框');
    expect(container.textContent).not.toContain('你');
    // Markdown syntax characters are parsed cleanly rather than printed verbatim.
    expect(container.textContent).toContain('升级要点');
    expect(container.textContent).not.toContain('###');
    expect(container.textContent).not.toContain('**');

    const copyBtn = container.querySelector<HTMLButtonElement>('button[aria-label="复制代码"]');
    expect(copyBtn).not.toBeNull();
    await act(async () => { copyBtn!.click(); });
    expect(mockClipboard).toHaveBeenCalledWith('const clean = true;');

    const toolPill = container.querySelector<HTMLButtonElement>('[data-testid="codex-tools-g1"]');
    expect(toolPill?.textContent).toContain('已执行 2 步');
    expect(toolPill?.textContent).toContain('命令 1 · 修改 1');
    await act(async () => { toolPill!.click(); });
    expect(toggled).toBe(1);
  });

  it('collapses the phone Agent composer at rest and expands into the circular send bar when typing', async () => {
    const inputRef = createRef<TerminalInputHandle>();
    const onSubmit = jest.fn(async () => ({ status: 'sent' as const, message: '已发送' }));
    const sessionState = { target: { workspaceId: 'w', surfaceId: 's' }, input: { busy: false, error: null } };
    const session = {
      getState: () => sessionState,
      subscribe: () => () => {},
      isConnected: true,
      sendText: jest.fn(),
      sendKey: jest.fn(),
      submitLine: onSubmit,
      pasteText: jest.fn(),
    } as unknown as TerminalSession;

    await act(async () => {
      root.render(
        <InputBar
          session={session}
          disabled={false}
          error={null}
          inputRef={inputRef}
          presentation="chat"
          nativeChat
          agentLabel="Chief"
          onSubmitLine={onSubmit}
        />,
      );
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(container.querySelector('[data-testid="agent-chat-composer"]')).not.toBeNull();
    expect(container.textContent).not.toContain('PHONE_KEYS');
    const textarea = container.querySelector('textarea')!;
    expect(textarea.placeholder).toBe('给 Chief 发消息…');
    // Collapsed at rest: secondary controls row is hidden until typing or keyboard focus.
    expect(container.querySelector('button[aria-label="全屏编辑长文本"]')).toBeNull();

    // Typing expands the capsule controls and activates the circular send button.
    await act(async () => {
      textarea.value = '帮我派一个子代理跑测试';
      textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    expect(container.querySelector('button[aria-label="全屏编辑长文本"]')).not.toBeNull();
    // Native Chief/Agent tab hides the raw PTY keyboard toggle.
    expect(container.querySelector('button[aria-label="终端按键"]')).toBeNull();

    const sendBtn = container.querySelector<HTMLButtonElement>('button[aria-label="发送消息到当前终端"]');
    expect(sendBtn).not.toBeNull();
    expect(sendBtn?.disabled).toBe(false);
    await act(async () => { sendBtn!.click(); });
    expect(onSubmit).toHaveBeenCalledWith('帮我派一个子代理跑测试');
  });

  it('renders cmux 2.0 style SettingsTile and NavRow in grouped sections', async () => {
    const onOpenAppearance = jest.fn();
    await act(async () => {
      root.render(
        <Section title="通用设置" icon="settings" tint="blue">
          <NavRow
            icon="palette"
            tint="purple"
            title="外观与主题"
            detail="整体配色、终端等宽字体与对话字号"
            value="黑曜"
            onPress={onOpenAppearance}
          />
        </Section>,
      );
    });
    expect(container.textContent).toContain('通用设置');
    expect(container.textContent).toContain('外观与主题');
    expect(container.textContent).toContain('黑曜');
    const rowBtn = container.querySelector<HTMLButtonElement>('button[aria-label*="外观与主题"]');
    expect(rowBtn).not.toBeNull();
    await act(async () => { rowBtn!.click(); });
    expect(onOpenAppearance).toHaveBeenCalledTimes(1);
  });

  it('renders a 4-tab capsule bar with a floating active-session mini pill and rich prose Markdown', async () => {
    const onOpenSession = jest.fn();
    const longCode = Array.from({ length: 30 }, (_, i) => `const row${i} = ${i};`).join('\n');
    const routes = [
      { key: 'k-index', name: 'index' },
      { key: 'k-sources', name: 'sources' },
      { key: 'k-terminal', name: 'terminal' },
      { key: 'k-inbox', name: 'inbox' },
      { key: 'k-settings', name: 'settings' },
    ];
    const descriptors = Object.fromEntries(
      routes.map((r) => [r.key, { options: { title: r.name === 'index' ? '工作区' : r.name === 'sources' ? '来源' : r.name === 'terminal' ? '终端' : r.name === 'inbox' ? '收件箱' : '设置' } }]),
    );

    await act(async () => {
      root.render(
        <>
          <MarkdownLite
            variant="prose"
            text={`| 模块 | 状态 |\n| --- | --- |\n| 对话 | 已完成 |\n\n\`\`\`ts\n${longCode}\n\`\`\``}
          />
          <TabBar
            state={{ index: 0, routes } as never}
            descriptors={descriptors as never}
            emitter={{} as never}
            insets={{ top: 0, bottom: 0, left: 0, right: 0 }}
            navigateToTab={jest.fn()}
            order={['index', 'sources', 'inbox', 'settings']}
            hiddenOn={['terminal']}
            badges={{ inbox: 3 }}
            activeSession={{
              title: 'Chief',
              workspaceTitle: 'panecast',
              kindBadge: '总管',
              attention: 'question',
              onOpen: onOpenSession,
            }}
          />
        </>,
      );
    });

    // 4 primary tabs shown; terminal route is not occupying a 5th tab slot.
    const tabs = [...container.querySelectorAll('button[role="tab"]')];
    expect(tabs).toHaveLength(4);
    expect(tabs.map((t) => t.getAttribute('aria-label'))).toEqual(['工作区', '来源', '收件箱，3 条未读', '设置']);

    // Active session floating mini pill jumps back to the live session.
    const livePill = container.querySelector<HTMLButtonElement>('[data-testid="active-session-pill"]');
    expect(livePill).not.toBeNull();
    expect(livePill?.textContent).toContain('Chief');
    expect(livePill?.textContent).toContain('待确认');
    await act(async () => { livePill!.click(); });
    expect(onOpenSession).toHaveBeenCalledTimes(1);

    // GFM table & long code folding work cleanly.
    expect(container.textContent).toContain('模块');
    expect(container.textContent).toContain('已完成');
    expect(container.textContent).toContain('展开全部 30 行代码');
    expect(container.textContent).not.toContain('row29');
    expect(isDiffBlock('@@ -1,2 +1,2 @@\n-old\n+new')).toBe(true);
  });
});

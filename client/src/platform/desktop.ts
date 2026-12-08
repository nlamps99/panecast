import type { SocketLike } from '../protocol/connection';

type SocketEvent = { id: string; type: 'open' | 'message' | 'error' | 'close'; data?: string; code?: number; reason?: string };
export type DesktopNotification = { title: string; body: string; computerId?: string; notificationId?: string;
  workspaceId?: string | null; surfaceId?: string | null; sourceId?: string | null; threadId?: string | null; force?: boolean };
export type DesktopBridge = {
  version: number;
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  request(id: string, url: string, options: { method: string; authorization?: string; body?: string }): Promise<{ status: number; body: string }>;
  abortRequest(id: string): void;
  connectSocket(id: string, url: string, protocols: string[], headers: Record<string, string>): Promise<void>;
  sendSocket(id: string, data: string): void;
  closeSocket(id: string): void;
  onSocket(listener: (event: SocketEvent) => void): () => void;
  dialog(options: { title: string; message?: string; buttons: string[]; cancelId: number }): Promise<number>;
  writeClipboard?(text: string): Promise<boolean>;
  notify?(options: DesktopNotification): Promise<boolean>;
  onNotification?(listener: (notification: DesktopNotification) => void): () => void;
  openNotificationSettings?(): Promise<void>;
  /** The gateway running on this computer, read from its owner-only credential file; null when absent. */
  localGateway?(): Promise<unknown>;
  /** Mac: keeps App Nap from suspending the app while computers are paired (it still allows idle system sleep). */
  keepAwake?(active: boolean): Promise<void>;
  /** Self-update (Mac): rejects on systems that update from the download page. */
  updateStatus?(): Promise<unknown>;
  /** Checks now and installs what it finds; resolves with the new status. */
  checkForUpdate?(): Promise<unknown>;
  restartToUpdate?(): Promise<void>;
  onUpdate?(listener: (status: unknown) => void): () => void;
  /** Downloads a shared file into Downloads/Panecast and opens it with the default app; other kinds are only revealed. */
  openSharedFile?(url: string, name: string): Promise<{ path: string; opened: boolean }>;
  /** Mac: fetches a download link's file into the app's cache, to drag it out of the window; resolves with its path. */
  fetchDragFile?(url: string, name: string): Promise<string>;
  /** Mac: drags a file or folder of this computer out of the window while the button is down; false when it was released already. */
  startFileDrag?(path: string): Promise<boolean>;
  /** Mac: downloads a link's file into Downloads/Panecast without opening it; resolves with its path. */
  downloadFile?(url: string, name: string): Promise<string>;
  /** Mac: shows a file of this computer in the Quick Look panel. */
  quickLook?(path: string): Promise<void>;
  /** The window's colour behind the page ("#rrggbb"), kept for the next launch: the theme's canvas. */
  setWindowBackground?(color: string): Promise<void>;
  /** Mac: the UTF-8 text of a file of this computer (up to 32 MB), for a large preview. */
  readTextFile?(path: string): Promise<string>;
  /** Mac: opens a file of this computer with its default app (documents and images), or shows it in Finder; true when opened. */
  showLocalFile?(path: string, reveal: boolean): Promise<boolean>;
  /** The Mac menu bar's custom items (`panecast-menu` event), by id; see `menuCommand` in ui/desktopShell. */
  onMenu?(listener: (id: string) => void): () => void;
  /** Mac: closes the window as its red button does (it hides; the app keeps running). */
  closeWindow?(): void;
  /** Mac: the menu bar's status item (ui/menuBar.ts), or null to remove it. */
  setTray?(model: TrayModel | null): Promise<void>;
  /** Mac: seconds since the keyboard or mouse was last used anywhere on this computer; null where unknown. */
  idleSeconds?(): Promise<number | null>;
  /** Mac: folder sync on this computer (sync/sides.ts): an operation on a folder named by id (folder_sync.rs). */
  folderSync?(op: string, args?: Record<string, unknown>): Promise<unknown>;
  /** Mac: the folder panel; resolves with the chosen folder's `{id, path}`, or null when cancelled. */
  pickSyncFolder?(message: string): Promise<unknown>;
  /** Mac: shows a synced folder in Finder. */
  revealSyncFolder?(id: string): Promise<void>;
  /** Mac: a terminal chosen in the status item's menu, by the id the model gave it; the window is already back. */
  onTray?(listener: (id: string) => void): () => void;
};
export type TrayModel = {
  /** Beside the icon; empty for the icon alone. */
  title: string;
  sections: { label: string; items: { id: string; text: string }[]; more: string | null }[];
  empty: string | null;
};
declare global { interface Window { panecastDesktop?: DesktopBridge } }
export function desktopBridge(): DesktopBridge | null {
  return typeof window !== 'undefined' && window.panecastDesktop?.version === 1 ? window.panecastDesktop : null;
}
/** The desktop app on Windows (WebView2); the Mac app runs in WKWebView. */
export function desktopOnWindows(): boolean {
  return desktopBridge() !== null && typeof navigator !== 'undefined' && /\bWindows\b/.test(navigator.userAgent);
}
let nextId = 0;
const uniqueId = () => `${Date.now()}-${++nextId}`;

/** HTTP uses the same authenticated native transport on mobile and desktop. */
export const serviceFetch: typeof fetch = async (input, init) => {
  const desktop = desktopBridge();
  if (!desktop) return fetch(input, init);
  const id = uniqueId();
  if (init?.signal?.aborted) throw new Error('请求已取消');
  const headers = new Headers(init?.headers);
  const abort = () => desktop.abortRequest(id);
  init?.signal?.addEventListener('abort', abort, { once: true });
  try {
    const result = await desktop.request(id, String(input), {
      method: init?.method ?? 'GET', authorization: headers.get('Authorization') ?? undefined,
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (init?.signal?.aborted) throw new Error('请求已取消');
    return new Response(result.status === 204 ? null : result.body, { status: result.status, headers: { 'Content-Type': 'application/json' } });
  } finally { init?.signal?.removeEventListener('abort', abort); }
};

export class DesktopSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onerror: SocketLike['onerror'] = null;
  onclose: SocketLike['onclose'] = null;
  private id = uniqueId();
  private unsubscribe: () => void;
  constructor(private bridge: DesktopBridge, url: string, protocols: string[], headers: Record<string, string>) {
    this.unsubscribe = bridge.onSocket((event) => {
      if (event.id !== this.id || this.readyState === 3) return;
      if (event.type === 'open') { this.readyState = 1; this.onopen?.({}); }
      else if (event.type === 'message') this.onmessage?.({ data: event.data });
      else if (event.type === 'error') this.onerror?.({});
      else this.finish(event.code, event.reason);
    });
    void bridge.connectSocket(this.id, url, protocols, headers).then(() => {
      // The view may have closed while the native socket was being created.
      if (this.readyState >= 2) bridge.closeSocket(this.id);
    }).catch(() => this.finish(1006, '连接失败'));
  }
  send(data: string) {
    if (this.readyState !== 1) throw new Error('连接已断开');
    this.bridge.sendSocket(this.id, data);
  }
  close() {
    if (this.readyState === 3) return;
    this.bridge.closeSocket(this.id);
    this.finish(1000, 'client stopped');
  }
  private finish(code?: number, reason?: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.unsubscribe();
    this.onclose?.({ code, reason });
  }
}

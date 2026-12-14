import type { SharedLink } from './sharedFiles';
import { parseSharedLink } from './sharedFiles';
import { describeError, type RpcChannel, type SurfaceTarget } from './terminalSession';

/**
 * Browsing a folder of the computer and pulling its files to this device.
 *
 * - The owner browses the terminal's own folder (`project.list`, rooted at the
 *   directory the terminal is in) and pulls a file through a download link
 *   (`project.file.link`), or, from a computer that cannot hand out links,
 *   reads a small file whole (`project.read`).
 * - A guest of a shared window browses only the shared folder
 *   (`share.dir.list`, or the flat `share.files.list` of an older gateway)
 *   and pulls through `share.file.link`. The gateway refuses `project.*`
 *   to guests, so nothing here can reach past the shared folder.
 */
export type RemoteEntry = { name: string; path: string; directory: boolean; size: number; mtimeMs: number | null };
export type RemoteListing = {
  /** The folder on the computer, when it says (the owner's). */
  root: string | null;
  path: string;
  entries: RemoteEntry[];
  truncated: boolean;
  /** An older shared computer lists only its newest files, without folders. */
  flat: boolean;
};
/** `path`: where the gateway found it, relative to the folder, when it says (a printed path found in a subfolder). */
export type ProjectFile = { name: string; mime_type: string; size: number; data_base64: string; text?: string; path?: string };

/** `project.read` answers with the whole file up to this size. */
export const READ_MAX_BYTES = 4 * 1024 * 1024;
const LIST_TIMEOUT_MS = 20_000;
const LINK_TIMEOUT_MS = 180_000;

const errorCode = (error: unknown) => (error as { code?: unknown } | null)?.code;

export function parseProjectFile(value: unknown): ProjectFile {
  if (!value || typeof value !== 'object') throw new Error('文件响应格式不正确');
  const v = value as Partial<ProjectFile>;
  if (typeof v.name !== 'string' || typeof v.mime_type !== 'string' || typeof v.size !== 'number' || typeof v.data_base64 !== 'string' || v.data_base64.length > 6 * 1024 * 1024) throw new Error('文件过大或格式不正确');
  const path = typeof v.path === 'string' && v.path && !v.path.startsWith('/') && !v.path.split('/').includes('..') ? v.path : undefined;
  return { name: v.name || 'download', mime_type: v.mime_type, size: v.size, data_base64: v.data_base64, ...(typeof v.text === 'string' ? { text: v.text } : {}), ...(path ? { path } : {}) };
}

const joinPath = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

/** One folder level, folders first. Entries with a name that could step out of the folder are dropped. */
export function parseListing(value: unknown, requested: string): RemoteListing {
  const v = (value ?? {}) as Record<string, unknown>;
  if (!Array.isArray(v.entries)) throw new Error('目录格式不正确');
  const path = typeof v.path === 'string' ? v.path : requested;
  const entries = v.entries.flatMap((item): RemoteEntry[] => {
    const e = (item ?? {}) as Record<string, unknown>;
    if (typeof e.name !== 'string' || !e.name || e.name === '.' || e.name === '..' || /[/\\]/.test(e.name)) return [];
    return [{ name: e.name, path: joinPath(path, e.name), directory: e.directory === true, size: typeof e.size === 'number' ? e.size : 0,
      mtimeMs: typeof e.mtime_ms === 'number' ? e.mtime_ms : null }];
  }).slice(0, 1000);
  entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }));
  return { root: typeof v.root === 'string' ? v.root : null, path, entries, truncated: v.truncated === true, flat: false };
}

/** `share.files.list` of an older gateway: the newest files of the whole shared folder, shown by their relative path. */
export function flatListing(value: unknown): RemoteListing {
  const files = (value as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) throw new Error('文件列表格式不正确');
  const entries = files.flatMap((item): RemoteEntry[] => {
    const f = (item ?? {}) as Record<string, unknown>;
    if (typeof f.path !== 'string' || !f.path || typeof f.size !== 'number') return [];
    return [{ name: f.path, path: f.path, directory: false, size: f.size, mtimeMs: typeof f.mtime_ms === 'number' ? f.mtime_ms : null }];
  }).slice(0, 500);
  return { root: null, path: '', entries, truncated: (value as { truncated?: unknown }).truncated === true, flat: true };
}

export interface RemoteFileSource {
  /** What the top folder is called in the path bar. */
  readonly rootLabel: string;
  /** Small text files can be shown here through `project.read`. */
  readonly canRead: boolean;
  list(path: string): Promise<RemoteListing>;
  link(path: string): Promise<SharedLink>;
  read(path: string): Promise<ProjectFile>;
}

/** A computer that cannot hand out download links: its gateway predates them, or it has no file relay. */
export function linksUnavailable(error: unknown): boolean {
  const code = errorCode(error);
  if (code === 'method_not_found' || code === 'file_links_unavailable') return true;
  // The standalone cmux relay answers unknown project methods this way.
  return code === 'internal_error' && /不支持/.test(String((error as Error).message));
}

/** Why links are missing, in words that say what would help. */
function noLinksReason(error: unknown): string {
  const code = errorCode(error);
  if (code === 'file_links_unavailable') return '这台电脑没有连接中转服务器';
  // The gateway before links answers its generic refusal; a source it cannot read files of says so itself.
  if (code === 'method_not_found' && /统一网关不支持这个操作/.test(String((error as Error).message))) return '电脑上的 Panecast 需要更新';
  if (code === 'internal_error') return '电脑上的 Panecast 需要更新';
  return describeError(error);
}

/** The folder the owner's terminal is in. */
export class ProjectFileSource implements RemoteFileSource {
  readonly rootLabel = '终端目录';
  readonly canRead = true;
  constructor(private readonly channel: RpcChannel, private readonly target: SurfaceTarget) {}
  private params(path: string) { return { workspace_id: this.target.workspaceId, surface_id: this.target.surfaceId, path }; }
  async list(path: string): Promise<RemoteListing> {
    return parseListing(await this.channel.call('project.list', this.params(path), LIST_TIMEOUT_MS), path);
  }
  async link(path: string): Promise<SharedLink> {
    return parseSharedLink(await this.channel.call('project.file.link', this.params(path), LINK_TIMEOUT_MS));
  }
  async read(path: string): Promise<ProjectFile> {
    return parseProjectFile(await this.channel.call('project.read', this.params(path), LINK_TIMEOUT_MS));
  }
}

/** The folder of a window someone shared, and nothing outside it. */
export class ShareFileSource implements RemoteFileSource {
  readonly rootLabel = '分享目录';
  readonly canRead = false;
  constructor(private readonly channel: RpcChannel) {}
  async list(path: string): Promise<RemoteListing> {
    try {
      return parseListing(await this.channel.call('share.dir.list', { path }, LIST_TIMEOUT_MS), path);
    } catch (error) {
      // Gateways before folder browsing refuse the method itself (forbidden to guests).
      const code = errorCode(error);
      if (path || (code !== 'forbidden' && code !== 'method_not_found')) throw error;
      return flatListing(await this.channel.call('share.files.list', {}, LIST_TIMEOUT_MS));
    }
  }
  async link(path: string): Promise<SharedLink> {
    return parseSharedLink(await this.channel.call('share.file.link', { path }, LINK_TIMEOUT_MS));
  }
  read(): Promise<ProjectFile> { return Promise.reject(new Error('分享窗口不能在这里预览文件')); }
}

const TEXT = /\.(txt|md|markdown|tex|bib|csv|tsv|json|ya?ml|toml|xml|log|ini|cfg|conf|env\.example|py|js|mjs|cjs|ts|tsx|jsx|sh|zsh|bash|r|m|c|h|cc|cpp|hpp|java|go|rs|rb|swift|kt|sql|css|scss|html?|vue|svelte|lua|php|pl|diff|patch|gitignore|dockerfile|makefile)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|ico|avif)$/i;
const IMAGE_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;
/** Read and shown as text here (with 复制文件内容); everything else goes to the system viewer. */
export function previewsAsText(entry: RemoteEntry): boolean {
  return !entry.directory && entry.size <= 512 * 1024 && (TEXT.test(entry.name) || /^(readme|license|makefile|dockerfile)$/i.test(entry.name));
}

/** Raster images shown directly inside the file sheet (with 取回到手机 to save or share). */
export function previewsAsImage(entry: RemoteEntry): boolean {
  return !entry.directory && entry.size > 0 && entry.size <= IMAGE_PREVIEW_MAX_BYTES && IMAGE.test(entry.name);
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
};

function imageMimeFor(name: string, reported?: string): string {
  if (reported && reported.startsWith('image/')) return reported;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_MIME_BY_EXT[ext] ?? 'image/png';
}

export type PullProgress = { path: string; name: string; received: number; total: number; phase: 'link' | 'download' };
export type RemoteFilesState = {
  listing: RemoteListing | null;
  loading: boolean;
  error: string | null;
  /** The file being pulled, and how far. */
  pulling: PullProgress | null;
  /** The file whose download link is being made for 链接. */
  linking: string | null;
  /** A text or image file shown in place of the listing. */
  preview: { entry: RemoteEntry; file: ProjectFile; imageUri?: string } | null;
  message: { text: string; error: boolean } | null;
};

export type Puller = {
  link(link: SharedLink, options: { onProgress(received: number, total: number): void; signal: AbortSignal; opened?: Window | null }): Promise<string>;
  data(file: ProjectFile): Promise<string>;
};

/** One folder at a time, with the file being pulled. */
export class RemoteFilesStore {
  private state: RemoteFilesState = { listing: null, loading: false, error: null, pulling: null, linking: null, preview: null, message: null };
  private listeners = new Set<() => void>();
  private generation = 0;
  private abort: AbortController | null = null;
  /** Why the computer hands out no links, once it turns out so: small files are read whole from then on. */
  private noLinks: string | null = null;
  /** The folder last asked for, which 重试 asks for again. */
  private requested = '';
  private progressAt = 0;

  /** `onPulled`: a file reached this device (the shared files bar clears its 刚改过 mark). */
  constructor(readonly source: RemoteFileSource, private readonly puller: Puller, private readonly onPulled?: (path: string) => void) {}

  getState = (): RemoteFilesState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(patch: Partial<RemoteFilesState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  async open(path = ''): Promise<void> {
    const token = ++this.generation;
    this.requested = path;
    this.set({ loading: true, error: null, preview: null });
    try {
      const listing = await this.source.list(path);
      if (token === this.generation) this.set({ listing, loading: false });
    } catch (error) {
      if (token !== this.generation) return;
      const code = errorCode(error);
      const text = code === 'method_not_found' ? '电脑上的 Panecast 不支持浏览文件，请更新后再试' : describeError(error);
      this.set({ loading: false, error: `读取失败：${text}` });
    }
  }

  refresh(): Promise<void> { return this.open(this.state.listing?.path ?? ''); }
  /** The folder that failed to open, or the one on screen. */
  retry(): Promise<void> { return this.open(this.state.error ? this.requested : this.state.listing?.path ?? ''); }

  /** The folder above, or nothing at the top. */
  up(): Promise<void> | null {
    const path = this.state.listing?.path;
    if (!path) return null;
    return this.open(path.split('/').slice(0, -1).join('/'));
  }

  async showText(entry: RemoteEntry): Promise<void> {
    if (!this.source.canRead) return;
    const token = ++this.generation;
    this.set({ loading: true, error: null });
    try {
      const file = await this.source.read(entry.path);
      if (token === this.generation) this.set({ loading: false, preview: { entry, file } });
    } catch (error) {
      if (token === this.generation) this.set({ loading: false, error: `读取失败：${describeError(error)}` });
    }
  }

  /** Shows an image inside the panel: reads up to 4 MB whole, or uses a temporary download link when larger or in a guest share. */
  async showImage(entry: RemoteEntry): Promise<void> {
    const token = ++this.generation;
    this.set({ loading: true, error: null });
    try {
      if (this.source.canRead && entry.size <= READ_MAX_BYTES) {
        try {
          const file = await this.source.read(entry.path);
          const mime = imageMimeFor(entry.name, file.mime_type);
          if (token === this.generation) {
            this.set({
              loading: false,
              preview: { entry, file: { ...file, mime_type: mime }, imageUri: `data:${mime};base64,${file.data_base64}` },
            });
          }
          return;
        } catch (error) {
          if (errorCode(error) !== 'too_large') throw error;
        }
      }
      const link = await this.source.link(entry.path);
      const mime = imageMimeFor(entry.name, link.type);
      if (token === this.generation) {
        this.set({
          loading: false,
          preview: {
            entry,
            file: { name: link.name || entry.name, mime_type: mime, size: link.size || entry.size, data_base64: '' },
            imageUri: link.url,
          },
        });
      }
    } catch (error) {
      if (token === this.generation) this.set({ loading: false, error: `读取失败：${describeError(error)}` });
    }
  }

  closePreview(): void { this.set({ preview: null }); }

  /** Brings the file to this device and opens it there. */
  async pull(entry: RemoteEntry, opened?: Window | null): Promise<void> {
    if (this.state.pulling || entry.directory) return;
    const abort = new AbortController();
    this.abort = abort;
    // The computer may take minutes to prepare a large file: 取消 must not wait for it.
    const cancelled = new Promise<never>((_resolve, reject) => abort.signal.addEventListener('abort', () => reject(new Error('已取消')), { once: true }));
    cancelled.catch(() => {});
    const unlessCancelled = <T,>(work: Promise<T>) => Promise.race([work, cancelled]);
    this.set({ pulling: { path: entry.path, name: entry.name, received: 0, total: entry.size, phase: 'link' }, message: null });
    try {
      let text: string;
      const link = this.noLinks !== null ? null : await unlessCancelled(this.source.link(entry.path).catch((error: unknown) => {
        if (!this.source.canRead || !linksUnavailable(error)) throw error;
        this.noLinks = noLinksReason(error);
        return null;
      }));
      if (abort.signal.aborted) throw new Error('已取消');
      if (link) {
        this.set({ pulling: { path: entry.path, name: entry.name, received: 0, total: link.size || entry.size, phase: 'download' } });
        text = await this.puller.link(link, {
          signal: abort.signal, opened,
          onProgress: (received, total) => this.progress(entry.path, received, total),
        });
      } else {
        opened?.close();
        if (entry.size > READ_MAX_BYTES) throw new Error(`${this.noLinks}，只能取回 4 MB 以内的文件`);
        const file = await unlessCancelled(this.source.read(entry.path));
        if (abort.signal.aborted) throw new Error('已取消');
        text = await this.puller.data(file);
      }
      this.set({ pulling: null, message: { text, error: false } });
      this.onPulled?.(entry.path);
    } catch (error) {
      opened?.close();
      const text = abort.signal.aborted ? '已取消' : `没能取回 ${entry.name}：${describeError(error)}`;
      this.set({ pulling: null, message: { text, error: !abort.signal.aborted } });
    } finally {
      if (this.abort === abort) this.abort = null;
    }
  }

  /** At most ten updates a second: every row re-renders with each. */
  private progress(path: string, received: number, total: number): void {
    const pulling = this.state.pulling;
    if (pulling?.path !== path) return;
    const now = Date.now();
    if (received < total && now - this.progressAt < 100) return;
    this.progressAt = now;
    this.set({ pulling: { ...pulling, received, total } });
  }

  cancelPull(): void { this.abort?.abort(); }

  /** The download link alone, to paste somewhere else. */
  async link(entry: RemoteEntry): Promise<SharedLink | null> {
    if (this.state.linking) return null;
    this.set({ linking: entry.path, message: { text: `电脑正在准备 ${entry.name} 的下载链接…`, error: false } });
    try {
      const link = await this.source.link(entry.path);
      this.set({ linking: null, message: null });
      return link;
    } catch (error) {
      this.set({ linking: null, message: { text: linksUnavailable(error) ? `不能生成下载链接：${noLinksReason(error)}` : `没能生成链接：${describeError(error)}`, error: true } });
      return null;
    }
  }

  say(text: string, error = false): void { this.set({ message: { text, error } }); }
  dismiss(): void { this.set({ message: null }); }
  dispose(): void { this.generation++; this.abort?.abort(); this.listeners.clear(); }
}

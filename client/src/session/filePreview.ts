import type { FileSource } from './fileTree';
import { describeError } from './terminalSession';

/**
 * The desktop's file preview, over the terminal: the file tree's selected file
 * or a path ⌘-clicked in the output. Text, code and Markdown show as text,
 * images as images, web pages rendered without their scripts; Word, PDF and
 * other documents a page cannot show get Quick Look and download buttons.
 * Files are read whole (`project.read`, `share.file.read`, up to 4 MB).
 */
export type PreviewFile = { path: string; name: string; local: string | null; size?: number; mtimeMs?: number };
export type PreviewContent =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image'; uri: string }
  | { kind: 'html'; html: string }
  | { kind: 'other'; note: string };
export type FilePreviewState = {
  file: PreviewFile | null;
  loading: boolean;
  error: string | null;
  content: PreviewContent | null;
  size: number | null;
  busy: string | null;
  message: { text: string; error: boolean } | null;
  /** A web page shown as its source instead of rendered; each file starts rendered. */
  source: boolean;
};

const READ_MAX = 4 * 1024 * 1024;
export const fileName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;
/** Characters of text drawn at most; the rest is one Quick Look or download away. */
export const TEXT_SHOWN = 200_000;
const IMAGES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', heic: 'image/heic' };
/** Kinds a page cannot show: Quick Look, the default app or a download. */
const DOCUMENTS = /\.(pdf|docx?|xlsx?|pptx?|key|pages|numbers|rtf|odt|ods|odp|epub|zip|gz|tgz|bz2|xz|rar|7z|tar|dmg|pkg|exe|mp4|mov|m4v|avi|mkv|webm|mp3|m4a|wav|aac|flac|ogg|psd|ai|sketch|fig|ttf|otf|woff2?|sqlite|db)$/i;

const textContent = (text: string): PreviewContent => ({ kind: 'text', text: text.slice(0, TEXT_SHOWN), truncated: text.length > TEXT_SHOWN });
const extension = (name: string) => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''; };
export function previewKind(name: string): 'image' | 'html' | 'document' | 'read' {
  if (IMAGES[extension(name)]) return 'image';
  if (/\.html?$/i.test(name)) return 'html';
  return DOCUMENTS.test(name) ? 'document' : 'read';
}

/** UTF-8 text of base64 bytes, or undefined when they are not text. */
export function decodeText(base64: string): string | undefined {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (bytes.includes(0)) return undefined;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch { return undefined; }
}

/** Text of a file too large to read over the connection (the Mac app reads it from disk or from a fetched copy); null when it cannot. */
export type LargeTextReader = (file: PreviewFile) => Promise<string | null>;

export class FilePreviewStore {
  private state: FilePreviewState = { file: null, loading: false, error: null, content: null, size: null, busy: null, message: null, source: false };
  private listeners = new Set<() => void>();
  private generation = 0;

  constructor(readonly source: FileSource, private readonly readLarge: LargeTextReader | null = null) {}

  getState = (): FilePreviewState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(patch: Partial<FilePreviewState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  async show(file: PreviewFile): Promise<void> {
    const generation = ++this.generation;
    const kind = previewKind(file.name);
    this.set({ file, loading: false, error: null, content: null, size: file.size ?? null, message: null, source: false });
    if (kind === 'document') { this.set({ content: { kind: 'other', note: '这类文件用「快速查看」或「打开」查看' } }); return; }
    this.set({ loading: true });
    try {
      if (file.size !== undefined && file.size > READ_MAX) { await this.showLarge(file, kind, generation); return; }
      const read = await this.source.read(file.path);
      if (generation !== this.generation) return;
      // A printed path the gateway found in a subfolder: the buttons (Finder, open, download) use where it really is.
      const relative = file.path.replace(/^\.\//, '');
      if (read.path && read.path !== relative && !file.path.startsWith('/') && !file.path.startsWith('~/')) {
        const local = file.local?.endsWith(`/${relative}`) ? `${file.local.slice(0, -relative.length)}${read.path}` : file.local;
        this.set({ file: { ...file, path: read.path, local } });
      }
      // Text over 512 KB comes as bytes only.
      const text = read.text ?? (kind !== 'image' ? decodeText(read.data_base64) : undefined);
      let content: PreviewContent;
      if (kind === 'image') content = { kind: 'image', uri: `data:${IMAGES[extension(file.name)]};base64,${read.data_base64}` };
      else if (kind === 'html' && text !== undefined) content = { kind: 'html', html: text };
      else if (text !== undefined) content = textContent(text);
      else content = { kind: 'other', note: '这不是文本文件，用「快速查看」或「打开」查看' };
      this.set({ loading: false, content, size: read.size });
    } catch (error) {
      if (generation !== this.generation) return;
      const code = String((error as { code?: unknown }).code ?? '');
      if (code === 'too_large') { await this.showLarge(file, kind, generation); return; }
      this.set({ loading: false, error: code === 'not_found' ? '找不到这个文件，可能已被移动或删除' : describeError(error) });
    }
  }

  /** A web page or text over 4 MB, read by the Mac app; anything else is for Quick Look. */
  private async showLarge(file: PreviewFile, kind: ReturnType<typeof previewKind>, generation: number): Promise<void> {
    const note = { kind: 'other' as const, note: '文件超过 4 MB，用「快速查看」或下载后查看' };
    if (kind === 'image' || !this.readLarge) { this.set({ loading: false, content: note }); return; }
    try {
      const text = await this.readLarge(file);
      if (generation !== this.generation) return;
      this.set({ loading: false, content: text === null ? note : kind === 'html' ? { kind: 'html', html: text } : textContent(text) });
    } catch (error) {
      if (generation !== this.generation) return;
      this.set({ loading: false, content: { kind: 'other', note: `${describeError(error)}` } });
    }
  }

  close(): void { this.generation++; if (this.state.file) this.set({ file: null, loading: false, error: null, content: null, message: null }); }
  toggleSource(): void { this.set({ source: !this.state.source }); }
  setBusy(path: string | null): void { this.set({ busy: path }); }
  busyPath(): string | null { return this.state.busy; }
  say(text: string, error = false): void { this.set({ message: { text, error } }); }
  dismiss(): void { if (this.state.message) this.set({ message: null }); }
}

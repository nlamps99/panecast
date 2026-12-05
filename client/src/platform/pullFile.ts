import { Directory, File, Paths } from 'expo-file-system';
import { createDownloadResumable } from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import { desktopBridge } from './desktop';

/** A file of the computer, as a short-lived download link or as its bytes. */
export type PulledLink = { url: string; name: string; size: number; type?: string };
export type PulledData = { name: string; mime_type: string; data_base64: string };
export type PullOptions = {
  onProgress?(received: number, total: number): void;
  signal?: AbortSignal;
  /** In a browser: a window opened during the tap, which survives the wait for the link. */
  opened?: Window | null;
};

const utf8Bytes = (char: string) => { const code = char.codePointAt(0)!; return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4; };
/** The first characters of `text` that fit in `budget` UTF-8 bytes, never half a character. */
function fitBytes(text: string, budget: number): string {
  let out = '', used = 0;
  for (const char of text) {
    used += utf8Bytes(char);
    if (used > budget) break;
    out += char;
  }
  return out;
}

/**
 * One path component that keeps what the user sees (spaces, CJK, brackets)
 * but cannot leave its folder. Long names are cut before the extension to
 * 200 UTF-8 bytes (Android allows 255 bytes per name).
 */
export function localName(name: string): string {
  const clean = String(name).replace(/[\u0000-\u001f\u007f/\\:]/g, '_').replace(/^[.\s]+/, '').trim();
  if (!clean) return 'download';
  const dot = clean.lastIndexOf('.');
  const extension = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : '';
  const stem = clean.slice(0, clean.length - extension.length);
  const budget = 200 - [...extension].reduce((sum, char) => sum + utf8Bytes(char), 0);
  return (fitBytes(stem, budget).trimEnd() || 'download') + extension;
}

const FOLDER = 'panecast-pulled';
/** Folders of pulls still downloading or on screen: a new pull removes only the others. */
const active = new Set<string>();
let sequence = 0;

/** A new folder for each pull, so the file keeps its own name; finished pulls are removed. */
function freshFolder(): Directory {
  const root = new Directory(Paths.cache, FOLDER);
  try {
    if (root.exists) for (const entry of root.list()) if (!active.has(entry.name)) entry.delete();
  } catch { /* A file still open elsewhere stays until a later pull. */ }
  const name = `${Date.now()}-${++sequence}`;
  active.add(name);
  const folder = new Directory(root, name);
  folder.create({ intermediates: true, idempotent: true });
  return folder;
}
const release = (folder: Directory) => { active.delete(folder.name); };

/** Quick Look on iOS, the viewer app on Android; the share sheet for what neither can show. */
async function present(file: File, mimeType: string | undefined): Promise<string> {
  try {
    const options = mimeType ? { mimeType } : undefined;
    if (await file.canPreview(options)) {
      await file.preview(options);
      return `已取回 ${file.name}`;
    }
  } catch { /* Fall back to the share sheet. */ }
  if (!await Sharing.isAvailableAsync()) throw new Error('这台设备不能打开或分享文件');
  await Sharing.shareAsync(file.uri, { ...(mimeType ? { mimeType } : {}), dialogTitle: file.name });
  return `已取回 ${file.name}，可以存到「文件」或用其他应用打开`;
}

/**
 * Brings a linked file to this device and opens it: the Mac app downloads it
 * into Downloads/Panecast, a browser opens the link, and a phone downloads it
 * into its cache and shows it with the system viewer, whose share button
 * saves it or hands it to another app.
 */
export async function pullLink(link: PulledLink, options: PullOptions = {}): Promise<string> {
  const desktop = desktopBridge();
  if (desktop?.openSharedFile) {
    const result = await desktop.openSharedFile(link.url, link.name);
    return result.opened ? `已打开：${result.path}` : `已下载到：${result.path}`;
  }
  if (Platform.OS === 'web') {
    const { opened } = options;
    if (opened && !opened.closed) opened.location.href = link.url; else window.open(link.url, '_blank', 'noopener');
    return `已在浏览器打开 ${link.name}`;
  }
  const folder = freshFolder();
  const target = new File(folder, localName(link.name));
  // The legacy download: the new API reads the finished file's size natively,
  // which crashed the app on iOS (expo-file-system 58.0.13, simulator 26).
  const download = createDownloadResumable(link.url, target.uri, {}, ({ totalBytesWritten, totalBytesExpectedToWrite }) =>
    options.onProgress?.(totalBytesWritten, totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : link.size));
  const cancel = () => { void download.cancelAsync(); };
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (options.signal?.aborted) throw new Error('已取消');
    const result = await download.downloadAsync();
    if (options.signal?.aborted) throw new Error('已取消');
    if (!result) throw new Error('下载没有完成，请重试');
    if (result.status < 200 || result.status >= 300) throw new Error(result.status === 404 || result.status === 410 ? '下载链接已过期，请重试' : `下载失败（${result.status}）`);
    return await present(target, viewerType(link.type));
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    release(folder);
  }
}

/** The catch-all type would make Android look for an app for "any file" instead of the file's own kind. */
const viewerType = (type: string | undefined) => (type && type !== 'application/octet-stream' ? type : undefined);

/** The same for a file read whole through the connection (`project.read`). */
export async function pullData(data: PulledData): Promise<string> {
  if (Platform.OS === 'web') {
    const a = document.createElement('a');
    a.href = `data:${data.mime_type};base64,${data.data_base64}`;
    a.download = localName(data.name);
    a.click();
    return `已下载 ${data.name}`;
  }
  const folder = freshFolder();
  try {
    const file = new File(folder, localName(data.name));
    file.create();
    await file.write(data.data_base64, { encoding: 'base64' });
    return await present(file, viewerType(data.mime_type));
  } finally {
    release(folder);
  }
}

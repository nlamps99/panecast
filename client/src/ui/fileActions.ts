import * as Clipboard from '../platform/clipboard';
import { desktopBridge } from '../platform/desktop';
import { fileName } from '../session/filePreview';
import { fetchedCopy, keepCopy } from './fileCopies';
import type { FileSource } from '../session/fileTree';
import { formatSize, openSharedLink } from '../session/sharedFiles';
import { describeError } from '../session/terminalSession';

/**
 * What the desktop does with a file of the file tree or a path clicked in the
 * terminal: open it with this Mac's app, show it in Quick Look, download it,
 * hand it to a drag out of the window. A file of this very Mac (the app beside
 * its own gateway) is used in place; any other comes through a download link.
 */
export type FileRef = {
  /** As the source takes it: relative to its folder, or absolute as a terminal printed it. */
  path: string;
  name: string;
  /** Where it is on this Mac, when it is on this Mac. */
  local: string | null;
  size?: number;
  mtimeMs?: number;
  directory?: boolean;
};
export type FileReporter = { say(text: string, error?: boolean): void; setBusy(path: string | null): void; busyPath(): string | null };

export function fileActions(source: FileSource, report: FileReporter) {
  const bridge = desktopBridge();
  const fail = (text: string, error: unknown) => report.say(`${text}：${describeError(error)}`, true);
  const remote = source.kind === 'share' ? '对方' : '';

  /** The file on this Mac: in place, or a copy fetched through a link (cached). Null when it cannot be. */
  const localCopy = async (ref: FileRef): Promise<string | null> => {
    if (ref.local) return ref.local;
    if (ref.directory) { report.say('文件夹只能从这台电脑上直接使用；可以选里面的文件', true); return null; }
    if (!bridge?.fetchDragFile) return null;
    const key = `${ref.path}\n${ref.size ?? ''}\n${ref.mtimeMs ?? ''}`;
    const cached = fetchedCopy(source, key);
    if (cached) return cached;
    report.setBusy(ref.path);
    try {
      const link = await source.link(ref.path);
      const path = await bridge.fetchDragFile(link.url, link.name);
      keepCopy(source, key, path);
      return path;
    } finally { report.setBusy(null); }
  };

  return {
    localCopy,
    canQuickLook: Boolean(bridge?.quickLook),
    canDownload: (ref: FileRef) => !ref.local && !ref.directory,
    canReveal: (ref: FileRef) => Boolean(ref.local && bridge?.showLocalFile),

    /** With this Mac's default app (documents and images; anything else is shown in Finder). */
    async open(ref: FileRef): Promise<void> {
      if (ref.directory || report.busyPath()) return;
      if (ref.local && bridge?.showLocalFile) {
        try { report.say((await bridge.showLocalFile(ref.local, false)) ? `已打开 ${ref.name}` : `已在 Finder 中显示 ${ref.name}`); }
        catch (error) { fail(`没能打开 ${ref.name}`, error); }
        return;
      }
      report.setBusy(ref.path);
      report.say(`正在从${remote}电脑取回 ${ref.name}${ref.size !== undefined ? `（${formatSize(ref.size)}）` : ''}…`);
      try { report.say(await openSharedLink(await source.link(ref.path))); }
      catch (error) { fail(`没能打开 ${ref.name}`, error); }
      finally { report.setBusy(null); }
    },

    async quickLook(ref: FileRef): Promise<void> {
      if (!bridge?.quickLook || report.busyPath()) return;
      if (!ref.local) report.say(`正在从${remote}电脑取回 ${ref.name}…`);
      try {
        const path = await localCopy(ref);
        if (!path) return;
        await bridge.quickLook(path);
        report.say(`快速查看 ${ref.name}（按空格或 Esc 关闭）`);
      } catch (error) { fail(`没能快速查看 ${ref.name}`, error); }
    },

    /** Into Downloads/Panecast on this Mac. */
    async download(ref: FileRef): Promise<void> {
      if (ref.directory || report.busyPath()) return;
      report.setBusy(ref.path);
      report.say(`正在下载 ${ref.name}${ref.size !== undefined ? `（${formatSize(ref.size)}）` : ''}…`);
      try {
        const link = await source.link(ref.path);
        if (bridge?.downloadFile) report.say(`已下载到「下载/Panecast/${fileName(await bridge.downloadFile(link.url, link.name))}」`);
        else report.say(await openSharedLink(link));
      } catch (error) { fail(`没能下载 ${ref.name}`, error); }
      finally { report.setBusy(null); }
    },

    async reveal(ref: FileRef): Promise<void> {
      if (!ref.local || !bridge?.showLocalFile) return;
      try { await bridge.showLocalFile(ref.local, true); } catch (error) { fail('没能在 Finder 中显示', error); }
    },

    async copy(text: string, done: string): Promise<void> {
      try { report.say((await Clipboard.setStringAsync(text)) ? done : '复制失败', false); } catch { report.say('复制失败', true); }
    },

    async copyLink(ref: FileRef): Promise<void> {
      report.setBusy(ref.path);
      try { const link = await source.link(ref.path); await this.copy(link.url, `已复制 ${ref.name} 的下载链接，1 小时内有效`); }
      catch (error) { fail('没能生成下载链接', error); }
      finally { report.setBusy(null); }
    },
  };
}
export type FileActions = ReturnType<typeof fileActions>;

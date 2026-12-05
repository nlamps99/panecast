import * as Sharing from 'expo-sharing';

import { localName, pullData, pullLink } from '../pullFile';

const mockPreview = jest.fn(async () => {});
const mockCanPreview = jest.fn(async (_options?: unknown) => true);
const mockWrite = jest.fn(async () => {});
const mockDownloads: { url: string; uri: string; options: Record<string, unknown> }[] = [];
const mockDeleted: string[] = [];
let mockListed: string[] = [];

jest.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => parts.map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri)).join('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) { this.uri = join(parts); }
    get exists() { return this.uri.endsWith('panecast-pulled'); }
    get name() { return this.uri.split('/').pop(); }
    list() { return mockListed.map((name) => new Directory(this, name)); }
    delete() { mockDeleted.push(this.uri); }
    create() {}
  }
  class File {
    uri: string;
    constructor(...parts: unknown[]) { this.uri = join(parts); }
    get name() { return this.uri.split('/').pop(); }
    create() {}
    write = mockWrite;
    canPreview = mockCanPreview;
    preview = mockPreview;
  }
  return { Directory, File, Paths: { cache: { uri: 'cache:' } } };
});
let mockStatus = 200;
jest.mock('expo-file-system/legacy', () => ({
  createDownloadResumable: (url: string, uri: string, options: object, onProgress: Function) => ({
    cancelAsync: async () => {},
    downloadAsync: async () => {
      mockDownloads.push({ url, uri, options: options as Record<string, unknown> });
      onProgress({ totalBytesWritten: 4, totalBytesExpectedToWrite: -1 });
      return { uri, status: mockStatus, headers: {} };
    },
  }),
}));

beforeEach(() => { mockListed = []; mockStatus = 200; mockDownloads.length = 0; mockDeleted.length = 0; jest.clearAllMocks(); });

describe('pulling a file to the phone', () => {
  it('keeps the file name but never a path', () => {
    expect(localName('论文 (终稿).docx')).toBe('论文 (终稿).docx');
    expect(localName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(localName('.env')).toBe('env');
    expect(localName('')).toBe('download');
    // Android allows 255 bytes per name: long names are cut before the extension, never inside a character.
    const long = localName(`${'报告'.repeat(100)}😀.docx`);
    expect(long.endsWith('.docx')).toBe(true);
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(200);
    expect(long).not.toMatch(/\uFFFD/);
  });

  it('downloads into a fresh cache folder and shows the file with Quick Look', async () => {
    const progress: [number, number][] = [];
    mockListed = ['old-1'];
    const text = await pullLink({ url: 'https://files.example/x', name: 'a/b.pdf', size: 9, type: 'application/pdf' }, { onProgress: (r, t) => progress.push([r, t]) });
    expect(mockDeleted).toEqual(['cache:/panecast-pulled/old-1']);
    expect(mockDownloads).toHaveLength(1);
    expect(mockDownloads[0].url).toBe('https://files.example/x');
    expect(mockDownloads[0].uri).toMatch(/^cache:\/panecast-pulled\/\d+-\d+\/a_b\.pdf$/);
    expect(progress).toEqual([[4, 9]]);
    expect(mockCanPreview).toHaveBeenCalledWith({ mimeType: 'application/pdf' });
    expect(mockPreview).toHaveBeenCalledWith({ mimeType: 'application/pdf' });
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(text).toBe('已取回 a_b.pdf');
  });

  it('keeps the folder of a pull still downloading', async () => {
    let finish: () => void = () => {};
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    mockCanPreview.mockImplementationOnce(async () => { await slow; return true; });
    const first = pullLink({ url: 'https://files.example/1', name: 'one.pdf', size: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const firstFolder = mockDownloads[0].uri.split('/')[2];
    mockListed = [firstFolder, 'stale'];
    await pullLink({ url: 'https://files.example/2', name: 'two.pdf', size: 1 });
    expect(mockDeleted).toEqual(['cache:/panecast-pulled/stale']);
    finish();
    await first;
  });

  it('reports an expired link instead of showing an error page', async () => {
    mockStatus = 410;
    await expect(pullLink({ url: 'https://files.example/x', name: 'a.pdf', size: 9 })).rejects.toThrow('下载链接已过期，请重试');
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it('offers the share sheet for what the system cannot show', async () => {
    mockCanPreview.mockResolvedValueOnce(false);
    const text = await pullData({ name: 'build.tgz', mime_type: 'application/octet-stream', data_base64: 'YWJj' });
    expect(mockWrite).toHaveBeenCalledWith('YWJj', { encoding: 'base64' });
    expect(mockCanPreview).toHaveBeenCalledWith(undefined);
    expect(mockPreview).not.toHaveBeenCalled();
    expect(Sharing.shareAsync).toHaveBeenCalledWith(expect.stringMatching(/build\.tgz$/), { dialogTitle: 'build.tgz' });
    expect(text).toBe('已取回 build.tgz，可以存到「文件」或用其他应用打开');
  });
});

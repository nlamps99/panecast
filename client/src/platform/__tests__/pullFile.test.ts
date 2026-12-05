import * as Sharing from 'expo-sharing';

import { localName, pullData, pullLink } from '../pullFile';

const mockPreview = jest.fn(async () => {});
const mockCanPreview = jest.fn(async (_options?: unknown) => true);
const mockWrite = jest.fn(async () => {});
const mockDownloads: { url: string; uri: string; options: Record<string, unknown> }[] = [];
const mockDeleted: string[] = [];

jest.mock('expo-file-system', () => {
  const join = (parts: unknown[]) => parts.map((part) => (typeof part === 'string' ? part : (part as { uri: string }).uri)).join('/');
  class Directory {
    uri: string;
    constructor(...parts: unknown[]) { this.uri = join(parts); }
    get exists() { return this.uri.endsWith('panecast-pulled'); }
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

beforeEach(() => { mockStatus = 200; mockDownloads.length = 0; mockDeleted.length = 0; jest.clearAllMocks(); });

describe('pulling a file to the phone', () => {
  it('keeps the file name but never a path', () => {
    expect(localName('论文 (终稿).docx')).toBe('论文 (终稿).docx');
    expect(localName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(localName('.env')).toBe('env');
    expect(localName('')).toBe('download');
  });

  it('downloads into a fresh cache folder and shows the file with Quick Look', async () => {
    const progress: [number, number][] = [];
    const text = await pullLink({ url: 'https://files.example/x', name: 'a/b.pdf', size: 9, type: 'application/pdf' }, { onProgress: (r, t) => progress.push([r, t]) });
    expect(mockDeleted).toEqual(['cache:/panecast-pulled']);
    expect(mockDownloads).toHaveLength(1);
    expect(mockDownloads[0].url).toBe('https://files.example/x');
    expect(mockDownloads[0].uri).toMatch(/^cache:\/panecast-pulled\/\d+\/a_b\.pdf$/);
    expect(progress).toEqual([[4, 9]]);
    expect(mockCanPreview).toHaveBeenCalledWith({ mimeType: 'application/pdf' });
    expect(mockPreview).toHaveBeenCalled();
    expect(Sharing.shareAsync).not.toHaveBeenCalled();
    expect(text).toBe('已取回 a_b.pdf');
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

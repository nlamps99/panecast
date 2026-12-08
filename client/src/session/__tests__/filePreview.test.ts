import { decodeText, FilePreviewStore, previewKind, TEXT_SHOWN } from '../filePreview';
import type { FileSource } from '../fileTree';
import { fetchedCopy, keepCopy } from '../../ui/fileCopies';

const file = (data: string, text?: string) => ({ name: 'x', mime_type: 'text/plain', size: data.length, data_base64: Buffer.from(data).toString('base64'), ...(text === undefined ? {} : { text }) });
function source(read: FileSource['read']): FileSource & { reads: string[] } {
  const reads: string[] = [];
  return { kind: 'project', reads, list: async () => ({ entries: [], truncated: false }), link: async () => { throw new Error('no'); },
    read: async (path) => { reads.push(path); return read(path); } };
}
const done = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('file preview', () => {
  it('sorts names into what the page shows and what Quick Look shows', () => {
    expect(['a.PNG', 'b.svg', 'c.html', 'd.HTM', 'e.pdf', 'f.docx', 'g.md', 'Makefile', 'h.mp4'].map(previewKind))
      .toEqual(['image', 'image', 'html', 'html', 'document', 'document', 'read', 'read', 'document']);
  });

  it('shows text, images and web pages, reading each once', async () => {
    const src = source(async (path) => path.endsWith('.png') ? file('png-bytes') : file('<h1>确认书</h1>', path.endsWith('.html') ? '<h1>确认书</h1>' : '# 标题'));
    const store = new FilePreviewStore(src);
    await store.show({ path: 'notes.md', name: 'notes.md', local: null });
    expect(store.getState().content).toEqual({ kind: 'text', text: '# 标题', truncated: false });
    await store.show({ path: '/Users/me/项目/确认书-v3.html', name: '确认书-v3.html', local: '/Users/me/项目/确认书-v3.html' });
    expect(store.getState().content).toEqual({ kind: 'html', html: '<h1>确认书</h1>' });
    await store.show({ path: 'out/plot.png', name: 'plot.png', local: null });
    expect(store.getState().content).toEqual({ kind: 'image', uri: `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}` });
    expect(src.reads).toEqual(['notes.md', '/Users/me/项目/确认书-v3.html', 'out/plot.png']);
  });

  it('does not read documents, large files or binaries into the page', async () => {
    const src = source(async () => file('\u0000\u0001'));
    const store = new FilePreviewStore(src);
    await store.show({ path: '论文.docx', name: '论文.docx', local: null, size: 10 });
    expect(store.getState().content?.kind).toBe('other');
    await store.show({ path: 'big.log', name: 'big.log', local: null, size: 5 * 1024 * 1024 });
    expect(store.getState().content).toMatchObject({ kind: 'other', note: expect.stringContaining('4 MB') });
    await store.show({ path: 'a.bin', name: 'a.bin', local: null });
    expect(store.getState().content).toMatchObject({ kind: 'other', note: expect.stringContaining('不是文本') });
    expect(src.reads).toEqual(['a.bin']);
  });

  it('cuts very long text and keeps only the newest file\'s answer', async () => {
    let finish: (value: ReturnType<typeof file>) => void = () => {};
    const slow = new Promise<ReturnType<typeof file>>((resolve) => { finish = resolve; });
    const src = source(async (path) => path === 'slow.txt' ? slow : file('x', 'y'.repeat(TEXT_SHOWN + 5)));
    const store = new FilePreviewStore(src);
    const first = store.show({ path: 'slow.txt', name: 'slow.txt', local: null });
    await store.show({ path: 'long.txt', name: 'long.txt', local: null });
    finish(file('old', 'old'));
    await first; await done();
    expect(store.getState().file?.path).toBe('long.txt');
    expect(store.getState().content).toMatchObject({ kind: 'text', truncated: true });
    store.close();
    expect(store.getState().file).toBeNull();
  });

  it('says what went wrong, and treats too large as a Quick Look case', async () => {
    const store = new FilePreviewStore(source(async (path) => { throw Object.assign(new Error('x'), { code: path === 'a' ? 'not_found' : 'too_large' }); }));
    await store.show({ path: 'a', name: 'a.txt', local: null });
    expect(store.getState().error).toMatch(/找不到/);
    await store.show({ path: 'b', name: 'b.txt', local: null });
    expect([store.getState().error, store.getState().content?.kind]).toEqual([null, 'other']);
  });

  it('reads text over 512 KB from its bytes, and large web pages through the Mac app', async () => {
    expect(decodeText(Buffer.from('长文本').toString('base64'))).toBe('长文本');
    expect(decodeText(Buffer.from([0xff, 0xfe]).toString('base64'))).toBeUndefined();
    const big = 'x'.repeat(600 * 1024);
    const src = source(async (path) => {
      if (path.endsWith('.html')) throw Object.assign(new Error('large'), { code: 'too_large' });
      return file(big);
    });
    const large: string[] = [];
    const store = new FilePreviewStore(src, async (f) => { large.push(f.local ?? f.path); return '<h1>大页面</h1>'; });
    await store.show({ path: 'log.txt', name: 'log.txt', local: null });
    expect(store.getState().content).toMatchObject({ kind: 'text', truncated: true });
    await store.show({ path: '/Users/me/确认书.html', name: '确认书.html', local: '/Users/me/确认书.html' });
    expect(store.getState().content).toEqual({ kind: 'html', html: '<h1>大页面</h1>' });
    await store.show({ path: 'b.html', name: 'b.html', local: null, size: 7 * 1024 * 1024 });
    expect(store.getState().content).toEqual({ kind: 'html', html: '<h1>大页面</h1>' });
    expect(large).toEqual(['/Users/me/确认书.html', 'b.html']);
    // A size known to be over 4 MB is not read over the connection.
    expect(src.reads).toEqual(['log.txt', '/Users/me/确认书.html']);
    // Without the Mac app's reader: Quick Look.
    const plain = new FilePreviewStore(src);
    await plain.show({ path: 'c.html', name: 'c.html', local: null, size: 7 * 1024 * 1024 });
    expect(plain.getState().content).toMatchObject({ kind: 'other', note: expect.stringContaining('4 MB') });
  });

  it('reuses a fetched copy for a short while, per source', () => {
    const a = source(async () => file('x')), b = source(async () => file('x'));
    keepCopy(a, 'k', '/cache/1/a.pdf', 1000);
    expect(fetchedCopy(a, 'k', 61_000)).toBe('/cache/1/a.pdf');
    expect(fetchedCopy(a, 'k', 200_000)).toBeNull();
    expect(fetchedCopy(b, 'k', 2000)).toBeNull();
  });

  it('takes up where the gateway found a printed path, for its buttons too', async () => {
    const found = { ...file('<h1>第一篇</h1>', '<h1>第一篇</h1>'), path: '请确认您是本人_公众号版/第一篇_四个人.html' };
    const store = new FilePreviewStore(source(async () => found));
    await store.show({ path: '第一篇_四个人.html', name: '第一篇_四个人.html', local: '/Users/me/分享/第一篇_四个人.html' });
    expect(store.getState().content).toEqual({ kind: 'html', html: '<h1>第一篇</h1>' });
    expect(store.getState().file).toMatchObject({ path: '请确认您是本人_公众号版/第一篇_四个人.html', local: '/Users/me/分享/请确认您是本人_公众号版/第一篇_四个人.html' });
  });
});

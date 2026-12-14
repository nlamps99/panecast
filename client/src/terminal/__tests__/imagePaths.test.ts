import { extractMessageImages, extractScreenImagePaths, hasTerminalInlineGraphics, isImagePath } from '../imagePaths';

describe('terminal and conversation image path detection', () => {
  it('recognizes local raster image paths and rejects remote URLs', () => {
    expect(isImagePath('/Users/me/shot.png')).toBe(true);
    expect(isImagePath('~/Downloads/photo.HEIC')).toBe(true);
    expect(isImagePath('out/图表.webp')).toBe(true);
    expect(isImagePath('src/index.ts')).toBe(false);
    expect(isImagePath('https://example.com/a.png')).toBe(false);
  });

  it('extracts structured attachments, markdown images, and quoted or bare local paths without duplicates', () => {
    const text = [
      '已保存截图：',
      '![主界面](out/main.png)',
      '![带空格](</Users/me/My Screen.jpg>)',
      '还有 `/tmp/chart 2.webp` 和 ~/Downloads/cmux-remote/20261214-iphone-image.jpg。',
      '外部链接 https://example.com/remote.png 不会自动拉取。',
      '重复提及 ./out/main.png 只保留一次。',
    ].join('\n');

    const extracted = extractMessageImages(text, [{ path: '/tmp/pasted.png', mimeType: 'image/png' }]);
    expect(extracted.map((item) => ({ path: item.path, label: item.label }))).toEqual([
      { path: '/tmp/pasted.png', label: 'pasted.png' },
      { path: 'out/main.png', label: '主界面' },
      { path: '/Users/me/My Screen.jpg', label: '带空格' },
      { path: '/tmp/chart 2.webp', label: 'chart 2.webp' },
      { path: '~/Downloads/cmux-remote/20261214-iphone-image.jpg', label: '20261214-iphone-image.jpg' },
    ]);
  });

  it('finds recent image paths and Kitty inline graphics placeholders in terminal rows', () => {
    const rows = [
      '\u001b[32m❯\u001b[0m ls out',
      '⏺ 生成了 out/a.png 和 /tmp/b.jpg',
      '普通文字 v1.2.3',
    ];
    expect(extractScreenImagePaths(rows)).toEqual(['out/a.png', '/tmp/b.jpg']);
    expect(hasTerminalInlineGraphics(rows)).toBe(false);
    expect(hasTerminalInlineGraphics(['hello', 'kitty \u{10EEEE} cell'])).toBe(true);
    expect(hasTerminalInlineGraphics(['\u001b]1337;File=inline=1:YWJj\u0007'])).toBe(true);
  });
});

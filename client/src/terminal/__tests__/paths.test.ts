import { asPath, pathAt } from '../paths';

const at = (line: string, word: string, inside = 2) => pathAt(line, line.indexOf(word) + inside);

describe('pathAt', () => {
  it('finds absolute paths with Chinese names, wherever the click lands on them', () => {
    const line = '已写入 /Users/nzx/code/note/write/项目/心灯-半年度分红权追加确认书-v3.html （共 3 页）';
    const path = '/Users/nzx/code/note/write/项目/心灯-半年度分红权追加确认书-v3.html';
    expect(at(line, path, 0)).toBe(path);
    expect(at(line, '心灯')).toBe(path);
    expect(pathAt(line, line.indexOf(path) + path.length)).toBe(path);
    expect(at(line, '已写入', 0)).toBeNull();
  });

  it('drops quotes, brackets, line numbers and closing punctuation', () => {
    expect(at('Error in "src/main.ts:12:5"', 'src')).toBe('src/main.ts');
    expect(at('see (./out/plot.png).', './out')).toBe('./out/plot.png');
    expect(at('保存到「~/Desktop/报告.pdf」。', '~/Desktop')).toBe('~/Desktop/报告.pdf');
    expect(at('⏺ Read(@docs/specs/a.md)', '@docs')).toBe('docs/specs/a.md');
    expect(at('Wrote README.md, done', 'README')).toBe('README.md');
    expect(at('open file:///tmp/a.txt', 'file:')).toBe('/tmp/a.txt');
  });

  it('leaves out what is not a file', () => {
    expect(at('see https://example.com/a.html now', 'https')).toBeNull();
    expect(at('version 1.2.3 released', '1.2')).toBeNull();
    expect(at('ratio 3/4 done', '3/4', 1)).toBeNull();
    expect(at('just words here', 'words')).toBeNull();
    expect(at('root is / ok', '/', 0)).toBeNull();
    expect(pathAt('', 0)).toBeNull();
  });

  it('keeps a folder path and a dotted name with letters', () => {
    expect(asPath('src/session')).toBe('src/session');
    expect(asPath('notes.v2.md')).toBe('notes.v2.md');
    expect(asPath('.env')).toBeNull();
  });
});

describe('paths in Chinese text', () => {
  it('stops at Chinese quotes and an ellipsis', () => {
    const line = '已保存到 “./notes/计划.md”。也写了‘第二篇.html’…';
    expect(pathAt(line, line.indexOf('计'))).toBe('./notes/计划.md');
    expect(pathAt(line, line.indexOf('二'))).toBe('第二篇.html');
  });
});

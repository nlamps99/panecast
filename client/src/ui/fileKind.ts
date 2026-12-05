import { colors } from './theme';

const KINDS: [RegExp, string, string][] = [
  [/\.pdf$/i, 'PDF', colors.red],
  [/\.(docx?|rtf|pages)$/i, 'Word', colors.blue],
  [/\.(xlsx?|csv|tsv|numbers)$/i, '表格', colors.green],
  [/\.(pptx?|key)$/i, 'PPT', colors.orange],
  [/\.(png|jpe?g|gif|webp|heic|svg)$/i, '图片', colors.magenta],
  [/\.(mp4|mov|m4v|webm|mp3|m4a|wav)$/i, '影音', colors.yellow],
  [/\.(zip|tar|gz|tgz|7z|rar|dmg|apk|ipa)$/i, '压缩', colors.inkDim],
  [/\.(md|txt|tex|bib|json|ya?ml|py|js|ts|tsx|sh|log)$/i, '文本', colors.cyan],
];

/** A short label and colour for a file's kind, from its name. */
export function fileKind(name: string): [string, string] {
  const found = KINDS.find(([pattern]) => pattern.test(name));
  return found ? [found[1], found[2]] : ['文件', colors.inkDim];
}

/** 刚刚 / N 分钟前 / MM-DD HH:mm. */
export function fileTime(mtimeMs: number, now = Date.now()): string {
  const minutes = Math.floor((now - mtimeMs) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const date = new Date(mtimeMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

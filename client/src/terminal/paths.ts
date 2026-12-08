/**
 * A file path in a line of terminal output, around a clicked character, as
 * VS Code's terminal finds them for ⌘-click: absolute (`/Users/…/a.html`),
 * home (`~/notes.md`), relative (`./out/a.png`, `src/main.ts`) or a bare file
 * name with an extension (`README.md`). Chinese and other letters are part of
 * a path; spaces, quotes, brackets and CJK punctuation end it. A trailing
 * `:12` or `:12:3` (a line and column) and trailing sentence punctuation are
 * dropped. Web addresses are not paths.
 */
const STOP = /[\s'"`()[\]{}<>|,;，。；：、！？「」『』（）《》【】〈〉“”‘’…]/;
const TRAILING = /[.:!?)\]}>，。；：！？…]+$/;

export function pathAt(text: string, offset: number): string | null {
  if (!text) return null;
  let at = Math.max(0, Math.min(offset, text.length - 1));
  // A click on the gap after a path's last character still names it.
  if (STOP.test(text[at] ?? ' ') && at > 0 && !STOP.test(text[at - 1])) at -= 1;
  if (STOP.test(text[at] ?? ' ')) return null;
  let start = at, end = at + 1;
  while (start > 0 && !STOP.test(text[start - 1])) start--;
  while (end < text.length && !STOP.test(text[end])) end++;
  return asPath(text.slice(start, end));
}

/** The token as a path, or null when it is not one. */
export function asPath(token: string): string | null {
  let path = token.replace(/^@/, '').replace(/^file:\/\//, '');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return null;
  path = path.replace(/(?::\d+){1,2}$/, '').replace(TRAILING, '').replace(/(?::\d+){1,2}$/, '');
  if (!path || path.length > 4096 || /^\/+$/.test(path) || path === '~' || path === '.' || path === '..') return null;
  const last = path.split('/').filter(Boolean).pop() ?? '';
  if (path.startsWith('/') || path.startsWith('~/') || path.startsWith('./') || path.startsWith('../')) return last ? path : null;
  // Relative without a marker: a folder path, or a file name with an extension (not a version like 1.2).
  if (path.includes('/')) return /[^\d./]/.test(path) ? path : null;
  return /^[^.\s].*\.[\p{L}\p{N}_-]{1,10}$/u.test(path) && /\p{L}/u.test(path.slice(path.lastIndexOf('.') + 1)) ? path : null;
}

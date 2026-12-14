import type { AgentImage } from '../session/sourceStore';
import { asPath } from './paths';
import { plainTerminalRows } from './textTools';

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|heic|heif|bmp|ico|avif)$/i;
/** Kitty graphics Unicode placeholder character (`U+10EEEE`). */
const KITTY_PLACEHOLDER = /\u{10EEEE}/u;
const STOP = /[\s'"`()[\]{}<>|,;，。；：、！？「」『』（）《》【】〈〉“”‘’…]/;

export type ExtractedImage = {
  key: string;
  path?: string;
  uri?: string;
  mimeType?: string;
  label: string;
};

/** True when `path` names a raster image file React Native can draw natively. */
export function isImagePath(path: string): boolean {
  const clean = path.trim().split(/[?#]/)[0] ?? '';
  if (!clean || clean.length > 4096 || clean.includes('\0')) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(clean) && !/^file:\/\//i.test(clean)) return false;
  return IMAGE_EXTENSION.test(clean);
}

function baseLabel(pathOrUri: string, fallback = '图片'): string {
  if (/^data:image\//i.test(pathOrUri)) return fallback;
  const clean = pathOrUri.replace(/^file:\/\//i, '').split(/[?#]/)[0] ?? '';
  const last = clean.split('/').filter(Boolean).pop();
  return last || fallback;
}

function normalizeCandidatePath(raw: string): string | null {
  const trimmed = raw.trim().replace(/^file:\/\//i, '');
  if (!trimmed || trimmed.length > 4096 || trimmed.includes('\0')) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return null;
  if ((trimmed.startsWith('/') || trimmed.startsWith('~/') || trimmed.startsWith('./') || trimmed.startsWith('../')) && isImagePath(trimmed)) {
    return trimmed;
  }
  const parsed = asPath(trimmed);
  return parsed && isImagePath(parsed) ? parsed : null;
}

/**
 * Finds local/computer images belonging to a conversation message:
 * 1. Structured `AgentImage` attachments from the transcript (`images` array).
 * 2. Markdown image tags (`![alt](path)` or `![alt](<path with spaces>)`).
 * 3. Quoted or bare local image file paths printed in the message text.
 *
 * Remote `http(s)://` URLs are deliberately skipped so viewing a conversation
 * never makes external web requests.
 */
export function extractMessageImages(text: string, structured?: readonly AgentImage[], max = 8): ExtractedImage[] {
  const out: ExtractedImage[] = [];
  const seen = new Set<string>();
  const addPath = (rawPath: string, alt?: string, mimeType?: string) => {
    if (out.length >= max) return;
    const normalized = normalizeCandidatePath(rawPath);
    if (!normalized) return;
    const dedupe = `path:${normalized.replace(/^\.\//, '')}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    out.push({
      key: dedupe,
      path: normalized,
      ...(mimeType ? { mimeType } : {}),
      label: alt?.trim() || baseLabel(normalized),
    });
  };
  const addUri = (uri: string, alt?: string, mimeType?: string) => {
    if (out.length >= max) return;
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(uri)) return;
    const dedupe = `uri:${uri.length}:${uri.slice(0, 64)}:${uri.slice(-32)}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    out.push({ key: dedupe, uri, ...(mimeType ? { mimeType } : {}), label: alt?.trim() || '图片' });
  };

  for (const item of structured ?? []) {
    if (!item) continue;
    if (item.path) addPath(item.path, undefined, item.mimeType);
    else if (item.uri) addUri(item.uri, undefined, item.mimeType);
  }

  if (!text || out.length >= max) return out;

  // Markdown images: ![alt](<path with spaces>) or ![alt](path "title")
  const markdown = /!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  let remaining = text.replace(markdown, (_full, rawAlt: string, bracketed?: string, plain?: string) => {
    const alt = rawAlt ?? '';
    const target = (bracketed ?? plain ?? '').trim();
    if (/^data:image\//i.test(target)) addUri(target, alt);
    else addPath(target, alt);
    return ' ';
  });

  // Quoted paths that may contain spaces: '/Users/me/My Shot.png', "/tmp/a b.jpg", `out/a b.webp`
  const quoted = /(['"`])((?:\/|~\/|\.\.?\/)[^'"`\r\n]{1,512}?\.(?:png|jpe?g|gif|webp|heic|heif|bmp|ico|avif))\1/gi;
  remaining = remaining.replace(quoted, (_full, _quote: string, inner: string) => {
    addPath(inner);
    return ' ';
  });

  // Whitespace/punctuation-delimited tokens outside already-matched spans
  const tokens = remaining.split(STOP);
  for (const token of tokens) {
    if (out.length >= max) break;
    if (!token || token.length < 5 || !token.includes('.')) continue;
    const candidate = asPath(token);
    if (candidate && isImagePath(candidate)) addPath(candidate);
  }

  return out;
}

/** Recent unique image paths visible in terminal rows (newest first). */
export function extractScreenImagePaths(rows: readonly string[], max = 4): string[] {
  if (!rows.length) return [];
  const plain = plainTerminalRows(rows);
  const found: string[] = [];
  const seen = new Set<string>();
  for (let i = plain.length - 1; i >= 0 && found.length < max; i--) {
    const line = plain[i];
    if (!line || !line.includes('.')) continue;
    const images = extractMessageImages(line, undefined, max - found.length);
    for (const image of images) {
      if (!image.path) continue;
      const key = image.path.replace(/^\.\//, '');
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(image.path);
      if (found.length >= max) break;
    }
  }
  return found;
}

/** True when terminal rows contain Kitty inline graphics Unicode placeholders or OSC 1337 image markers. */
export function hasTerminalInlineGraphics(rows: readonly string[]): boolean {
  for (const row of rows) {
    if (KITTY_PLACEHOLDER.test(row) || row.includes(']1337;File=')) return true;
  }
  return false;
}

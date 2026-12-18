import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/**
 * Files kept, newest use first. A Codex session that screenshots a lot holds
 * a few hundred images in the stretch the phone reads, so 200 removed images
 * the phone was still showing.
 */
const MAX_CACHED_FILES = 600;
const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/avif': 'avif',
};
const IMAGE_PATH = /\.(png|jpe?g|gif|webp|heic|heif|bmp|ico|avif)$/i;

const directory = join(tmpdir(), 'panecast-conversation-images');
const memo = new Map();
let directoryReady = false;
let writesSinceSweep = 0;

function ensureDirectory() {
  if (directoryReady && existsSync(directory)) return;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  directoryReady = true;
}

/** Marks a cached image as just used, so the sweep keeps it over ones nobody asks for. */
function touch(path) {
  try { const now = new Date(); utimesSync(path, now, now); } catch {}
}

function sweepOldFiles() {
  try {
    const entries = readdirSync(directory)
      .map((name) => {
        const path = join(directory, name);
        const info = statSync(path, { throwIfNoEntry: false });
        return info?.isFile() ? { path, mtimeMs: info.mtimeMs } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(MAX_CACHED_FILES)) {
      try { unlinkSync(stale.path); } catch {}
    }
  } catch {}
}

/**
 * Materializes an inline base64 conversation image to an owner-only temporary
 * file so `terminal.conversation` responses stay small and the client loads
 * images on demand through `project.read`.
 */
export function materializeBase64Image(base64, mimeType = 'image/png') {
  if (typeof base64 !== 'string' || !base64 || base64.length > Math.ceil(MAX_IMAGE_BYTES * 1.4)) return null;
  const normalizedMime = typeof mimeType === 'string' ? mimeType.toLowerCase().trim() : 'image/png';
  const ext = EXT_BY_MIME[normalizedMime];
  if (!ext) return null;
  const memoKey = `${ext}:${base64.length}:${base64.slice(0, 48)}:${base64.slice(-48)}`;
  const hit = memo.get(memoKey);
  if (hit && existsSync(hit.path)) { touch(hit.path); return hit; }
  let data;
  try { data = Buffer.from(base64, 'base64'); } catch { return null; }
  if (!data.length || data.length > MAX_IMAGE_BYTES) return null;
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 32);
  try {
    ensureDirectory();
    const path = join(directory, `${hash}.${ext}`);
    try { writeFileSync(path, data, { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error?.code !== 'EEXIST') return null; touch(path); }
    if (++writesSinceSweep >= 32) { writesSinceSweep = 0; sweepOldFiles(); }
    const entry = { path, mime_type: normalizedMime === 'image/jpg' ? 'image/jpeg' : normalizedMime };
    memo.set(memoKey, entry);
    while (memo.size > MAX_CACHED_FILES) memo.delete(memo.keys().next().value);
    return entry;
  } catch {
    return null;
  }
}

export function materializeDataUrlImage(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) return null;
  return materializeBase64Image(match[2].replace(/\s+/g, ''), match[1]);
}

/** Normalizes raw image descriptors from conversation records into `{ path, mime_type? }` references. */
export function normalizeConversationImages(rawImages) {
  if (!Array.isArray(rawImages) || !rawImages.length) return [];
  const seen = new Set();
  const out = [];
  for (const raw of rawImages) {
    if (!raw || out.length >= 12) continue;
    let item = null;
    if (typeof raw.path === 'string' && raw.path.trim() && raw.path.length <= 4096 && !raw.path.includes('\0')) {
      item = { path: raw.path.trim(), ...(typeof raw.mime_type === 'string' ? { mime_type: raw.mime_type } : {}) };
    } else if (typeof raw.dataUrl === 'string') {
      item = materializeDataUrlImage(raw.dataUrl);
    } else if (typeof raw.base64 === 'string') {
      item = materializeBase64Image(raw.base64, raw.mime_type);
    }
    if (item && !seen.has(item.path)) {
      seen.add(item.path);
      out.push(item);
    }
  }
  return out;
}

export function isImageFilePath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 4096 && !path.includes('\0') && IMAGE_PATH.test(path);
}

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_RAW_PIXEL_BYTES = 32 * 1024 * 1024;
const MAX_TERMINAL_PNG_BYTES = 16 * 1024 * 1024;
const MAX_GRAPHIC_DIMENSION = 4096;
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

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBuf.copy(out, 4);
  if (data.length) data.copy(out, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) {
    crc = CRC32_TABLE[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
  }
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
  return out;
}

/**
 * Encodes raw 8-bit RGB (`channels = 3`) or RGBA (`channels = 4`) pixel bytes
 * into a standard PNG buffer using built-in `node:zlib`.
 */
export function encodeRawPixelsToPng(width, height, raw, channels = 4) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || width > MAX_GRAPHIC_DIMENSION || height > MAX_GRAPHIC_DIMENSION) return null;
  if (channels !== 3 && channels !== 4) return null;
  const stride = width * channels;
  const expected = stride * height;
  if (!Buffer.isBuffer(raw) || raw.length !== expected || expected > MAX_RAW_PIXEL_BYTES) return null;

  const scanlines = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const dst = y * (1 + stride);
    scanlines[dst] = 0;
    raw.copy(scanlines, dst + 1, y * stride, (y + 1) * stride);
  }
  const compressed = deflateSync(scanlines, { level: 6 });
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = channels === 4 ? 6 : 2; // RGBA or RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Materializes a cmux 2.0 `render.graphics.images[]` entry (`rgba`, `rgb`, or
 * compressed raster format) into an owner-only PNG file on disk.
 */
export function materializeTerminalGraphic(graphic) {
  if (!graphic || typeof graphic !== 'object') return null;
  const format = typeof graphic.format === 'string' ? graphic.format.toLowerCase().trim() : '';
  const data = typeof graphic.data === 'string' ? graphic.data.trim() : '';
  if (!data) return null;
  const width = Number(graphic.width);
  const height = Number(graphic.height);
  const dims = Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 ? { width, height } : {};

  if (format === 'png' || format === 'jpeg' || format === 'jpg' || format === 'webp' || format === 'gif') {
    const mime = format === 'jpg' ? 'image/jpeg' : `image/${format}`;
    const saved = materializeBase64Image(data, mime);
    return saved ? { ...saved, ...dims } : null;
  }
  if (format !== 'rgba' && format !== 'rgb') return null;
  if (!dims.width || !dims.height || dims.width > MAX_GRAPHIC_DIMENSION || dims.height > MAX_GRAPHIC_DIMENSION) return null;
  const channels = format === 'rgba' ? 4 : 3;
  const expected = dims.width * dims.height * channels;
  if (expected > MAX_RAW_PIXEL_BYTES || data.length > Math.ceil(expected * 1.4) + 64) return null;

  const memoKey = `raw:${format}:${dims.width}x${dims.height}:${data.length}:${data.slice(0, 48)}:${data.slice(-48)}`;
  const hit = memo.get(memoKey);
  if (hit && existsSync(hit.path)) { touch(hit.path); return hit; }

  let raw;
  try { raw = Buffer.from(data, 'base64'); } catch { return null; }
  if (raw.length !== expected) return null;
  const png = encodeRawPixelsToPng(dims.width, dims.height, raw, channels);
  if (!png || !png.length || png.length > MAX_TERMINAL_PNG_BYTES) return null;

  const hash = createHash('sha256').update(png).digest('hex').slice(0, 32);
  try {
    ensureDirectory();
    const path = join(directory, `${hash}.png`);
    try { writeFileSync(path, png, { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error?.code !== 'EEXIST') return null; touch(path); }
    if (++writesSinceSweep >= 32) { writesSinceSweep = 0; sweepOldFiles(); }
    const entry = { path, mime_type: 'image/png', width: dims.width, height: dims.height };
    memo.set(memoKey, entry);
    while (memo.size > MAX_CACHED_FILES) memo.delete(memo.keys().next().value);
    return entry;
  } catch {
    return null;
  }
}

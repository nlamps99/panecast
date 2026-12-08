// The process that touches a synced folder for the gateway (folder-sync.mjs).
//
// A guest's Claude can write into the shared folder and swap a folder for a
// link at any moment, so a path checked first and used afterwards may lead
// elsewhere by then. This process never follows a path it has not just
// stood in: it changes into the folder (chdir), asks the system where it now
// is (getcwd, the folder's real place) and refuses unless that is exactly
// the expected place inside the root. From there it only names entries of
// that folder, one component, never a path. The directory it stands in
// cannot be swapped under it, and a guest cannot move a folder out of the
// share. One request at a time: the current folder is this process's state.
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const TEMP = /^\.panecast-sync-/;
const MAX_ENTRIES = 20_000;
const COPY_BYTES = 1024 * 1024;

class Refused extends Error { constructor(code, message) { super(message); this.code = code; } }
const conflict = (message = '文件在这期间改过了') => new Refused('sync_conflict', message);
const forbidden = (guest) => new Refused('forbidden', guest ? '只能同步分享目录里的文件' : '不能同步这个位置');
const fileState = (info) => ({ size: info.size, mtime_ms: Math.floor(info.mtimeMs) });
const same = (info, expect) => info.size === expect.size && Math.floor(info.mtimeMs) === expect.mtime_ms;

function matcher(patterns) {
  const expressions = (patterns ?? []).map((pattern) =>
    new RegExp(`^${[...pattern].map((c) => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('')}$`, 'u'));
  return (name) => expressions.some((expression) => expression.test(name));
}

/** Stands in `root/parts…`, or refuses: the folder must really be there, not reached through a link. */
function enter(root, parts, guest) {
  const target = parts.length ? join(root, ...parts) : root;
  try { process.chdir(target); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Refused('not_found', '文件夹不见了');
    throw error;
  }
  if (process.cwd() !== target) throw forbidden(guest);
}

/** The entry `name` of the current folder, without following it; null when there is none. */
async function entry(name) {
  try { return await lstat(name); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

/** A regular file of the current folder to replace or delete, or null; anything else is a conflict. */
async function fileHere(name, guest) {
  const info = await entry(name);
  if (!info) return null;
  if (info.isSymbolicLink()) throw forbidden(guest);
  if (!info.isFile()) throw conflict('这里现在不是文件');
  if (guest && info.nlink > 1) throw forbidden(true);
  return info;
}

async function scan({ root, guest, exclude }) {
  const excluded = matcher(exclude);
  const entries = [];
  const queue = [[]];
  while (queue.length) {
    const parts = queue.shift();
    try { enter(root, parts, guest); }
    catch (error) {
      // Gone since its parent was listed: its files are gone too. Anything else (a link now) stops the listing.
      if (error.code === 'not_found' && parts.length) continue;
      throw error.code === 'not_found' ? new Refused('not_found', '同步的文件夹不见了') : new Refused('scan_failed', '文件夹正在变化，稍后再试');
    }
    let listed;
    try { listed = await readdir('.', { withFileTypes: true }); }
    catch (error) {
      if (error.code === 'ENOENT' && parts.length) continue;
      throw new Refused('scan_failed', `读不出文件夹 ${parts.join('/') || '/'}：${error.code ?? error.message}`);
    }
    for (const item of listed) {
      const name = item.name;
      if (TEMP.test(name) || excluded(name) || (guest && name.startsWith('.')) || name.includes('\\')) continue;
      const path = [...parts, name].join('/');
      if (entries.length >= MAX_ENTRIES) return { entries, truncated: true };
      if (item.isSymbolicLink()) { entries.push({ path, link: true }); continue; }
      if (item.isDirectory()) { entries.push({ path, dir: true }); queue.push([...parts, name]); continue; }
      if (!item.isFile()) continue;
      let info;
      try { info = await lstat(name); } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw new Refused('scan_failed', `读不出 ${path}：${error.code ?? error.message}`);
      }
      if (info.isSymbolicLink()) { entries.push({ path, link: true }); continue; }
      if (!info.isFile()) continue;
      entries.push({ path, ...fileState(info), ...(info.mode & 0o100 ? { exec: true } : {}), ...(guest && info.nlink > 1 ? { linked: true } : {}) });
    }
  }
  return { entries, truncated: false };
}

/** Opens a file of `parts` to read, checked against `expect`. */
async function openFile({ root, guest, parts, expect, maxFileBytes }) {
  enter(root, parts.slice(0, -1), guest);
  let handle;
  try { handle = await open(parts.at(-1), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Refused('not_found', '文件不见了');
    if (error.code === 'ELOOP') throw forbidden(guest);
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw conflict('这里现在不是文件');
    if (guest && info.nlink > 1) throw forbidden(true);
    if (expect && !same(info, expect)) throw conflict();
    if (info.size > maxFileBytes) throw new Refused('too_large', '文件太大，不同步');
    return { handle, info };
  } catch (error) { await handle.close().catch(() => {}); throw error; }
}

async function read(request) {
  const { handle, info } = await openFile(request);
  try {
    const data = Buffer.alloc(Math.min(request.length, Math.max(0, info.size - request.offset)));
    let done = 0;
    while (done < data.length) {
      const { bytesRead } = await handle.read(data, done, data.length - done, request.offset + done);
      if (!bytesRead) break;
      done += bytesRead;
    }
    if (done !== data.length) throw conflict('文件正在变化');
    const packed = Array.isArray(request.accept) && request.accept.includes('deflate-raw') && compressible(request.parts.at(-1), data) ? deflateRawSync(data, { level: 6 }) : null;
    // Compressed only when it saves a tenth or more: pictures, videos and archives are packed already.
    const send = packed && packed.length < data.length * 0.9 ? packed : null;
    return { data_base64: (send ?? data).toString('base64'), ...(send ? { encoding: 'deflate-raw' } : {}), ...fileState(info), done: request.offset + done >= info.size };
  } finally { await handle.close().catch(() => {}); }
}

/** Kinds that are compressed already: sent as they are. */
const PACKED = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'avif', 'mp4', 'mov', 'm4v', 'mkv', 'avi', 'webm', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus',
  'zip', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst', 'docx', 'xlsx', 'pptx', 'key', 'pages', 'numbers', 'pdf', 'woff', 'woff2', 'dmg', 'apk', 'ipa', 'jar']);
export function compressible(name, data) {
  return data.length >= 256 && !PACKED.has(extname(name).slice(1).toLowerCase());
}

async function hash(request) {
  const { handle, info } = await openFile(request);
  try {
    const digest = createHash('sha256');
    const buffer = Buffer.alloc(COPY_BYTES);
    for (let position = 0; ;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break;
      digest.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return { sha256: digest.digest('hex'), ...fileState(info) };
  } finally { await handle.close().catch(() => {}); }
}

/** Makes each folder of `parts`, standing in its parent each time. */
async function folders(root, parts, guest) {
  for (let i = 0; i < parts.length; i++) {
    enter(root, parts.slice(0, i), guest);
    const info = await entry(parts[i]);
    if (!info) {
      try { await mkdir(parts[i], { mode: 0o755 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const made = await entry(parts[i]);
      if (!made?.isDirectory() || made.isSymbolicLink()) throw conflict('这里已经有同名文件');
    } else if (info.isSymbolicLink()) throw forbidden(guest);
    else if (!info.isDirectory()) throw conflict('这里已经有同名文件');
  }
}

/** Copies the chunks collected in `part` (the gateway's own folder) into an open file. */
async function copyInto(part, handle) {
  const source = await open(part, 'r');
  try {
    const buffer = Buffer.alloc(COPY_BYTES);
    for (;;) {
      const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      let written = 0;
      while (written < bytesRead) written += (await handle.write(buffer, written, bytesRead - written)).bytesWritten;
    }
  } finally { await source.close().catch(() => {}); }
}

/**
 * Puts a received file in place if what is there is still `expect` (null:
 * nothing): written to a new hidden file beside it, checked once more, then
 * renamed over it, or linked in where nothing may be (so a file made
 * meanwhile is never replaced). Returns the state of the file it put there.
 */
async function place({ root, guest, parts, part, expect, mtimeMs, exec, uploadId }) {
  const folder = parts.slice(0, -1), name = parts.at(-1);
  await folders(root, folder, guest);
  enter(root, folder, guest);
  const before = await fileHere(name, guest);
  if (expect ? !before || !same(before, expect) : before) throw before || !expect ? conflict() : conflict('文件在这期间删掉了');
  // exec null: keep the permissions the file has (a shared window's copy does not know them).
  const mode = before ? (exec === null ? before.mode & 0o777 : exec ? (before.mode & 0o777) | 0o100 : before.mode & 0o666) : exec ? 0o755 : 0o644;
  const temp = `.panecast-sync-${uploadId}.tmp`;
  const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let placed;
  try {
    try {
      await copyInto(part, handle);
      await handle.chmod(mode);
      await handle.utimes(new Date(mtimeMs), new Date(mtimeMs));
      placed = fileState(await handle.stat());
    } finally { await handle.close(); }
    // Checked again just before: an edit saved during the copy is not replaced.
    const now = await fileHere(name, guest);
    if (before ? !now || now.ino !== before.ino || !same(now, expect) : now) throw conflict();
    if (before) await rename(temp, name);
    else {
      try { await link(temp, name); await unlink(temp); }
      catch (error) {
        if (error.code === 'EEXIST') throw conflict();
        // Disks without hard links (exFAT, many network shares): checked once more, then renamed.
        if (!['ENOTSUP', 'EPERM', 'EOPNOTSUPP', 'EXDEV'].includes(error.code)) throw error;
        if (await fileHere(name, guest)) throw conflict();
        await rename(temp, name);
      }
    }
    return placed;
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** A free name in `folder` for a file moving to the Trash. */
async function freeName(folder, name) {
  const extension = extname(name), stem = name.slice(0, name.length - extension.length);
  const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '.');
  for (let n = 0; n < 100; n++) {
    const candidate = join(folder, n === 0 ? name : `${stem} ${time}${n > 1 ? ` ${n}` : ''}${extension}`);
    if (!(await lstat(candidate).then(() => true, () => false))) return candidate;
  }
  throw new Refused('sync_failed', '回收站里同名文件太多');
}

/** Moves the current folder's entry `name` into the Trash, or the gateway's own trash where the Trash refuses. */
async function trash(name, { home, gatewayTrash }) {
  const day = gatewayTrash ? join(gatewayTrash, new Date().toISOString().slice(0, 10)) : null;
  let last;
  for (const folder of [join(home, '.Trash'), day].filter(Boolean)) {
    try {
      if (folder === day) await mkdir(folder, { recursive: true, mode: 0o700 });
      const to = await freeName(folder, basename(name));
      await rename(name, to);
      return folder === day ? 'gateway' : 'trash';
    } catch (error) {
      if (error instanceof Refused) throw error;
      if (error.code === 'ENOENT' && !(await entry(name))) throw conflict('文件在这期间删掉了');
      if (!['EPERM', 'EACCES', 'EXDEV', 'ENOENT'].includes(error.code)) throw error;
      last = error;
    }
  }
  throw new Refused('trash_unavailable', last?.code === 'EXDEV' ? '文件在另一个磁盘上，没法移到回收站' : '没法移到回收站');
}

async function remove({ root, guest, parts, expect, dir, home, gatewayTrash }) {
  const folder = parts.slice(0, -1), name = parts.at(-1);
  try { enter(root, folder, guest); } catch (error) { if (error.code === 'not_found') return { gone: true }; throw error; }
  if (dir) {
    const info = await entry(name);
    if (!info) return { gone: true };
    if (info.isSymbolicLink()) throw forbidden(guest);
    if (!info.isDirectory()) throw conflict('这里现在不是文件夹');
    enter(root, parts, guest);
    await unlink('.DS_Store').catch(() => {});
    enter(root, folder, guest);
    try { await rmdir(name); return { removed: true }; }
    catch (error) { if (['ENOTEMPTY', 'EEXIST'].includes(error.code)) return { kept: true }; if (error.code === 'ENOENT') return { gone: true }; throw error; }
  }
  const info = await fileHere(name, guest);
  if (!info) return { gone: true };
  if (!expect || !same(info, expect)) throw conflict();
  return { removed: true, trash: await trash(name, { home, gatewayTrash }) };
}

/**
 * A file renamed or moved on the other side: moved here too instead of copied
 * again. Through the gateway's own folder (`staging`, same disk): out of the
 * old folder, then into the new one, each step naming one entry of a folder
 * this process stands in. If the second step fails it goes back.
 */
async function move({ root, guest, from, to, expect, staging }) {
  const fromFolder = from.slice(0, -1), toFolder = to.slice(0, -1);
  await folders(root, toFolder, guest);
  enter(root, toFolder, guest);
  if (await entry(to.at(-1))) throw conflict('新位置已经有文件');
  enter(root, fromFolder, guest);
  const info = await fileHere(from.at(-1), guest);
  if (!info) throw new Refused('not_found', '文件不见了');
  if (!expect || !same(info, expect)) throw conflict();
  await mkdir(staging, { recursive: true, mode: 0o700 });
  const held = join(staging, `move-${randomUUID()}`);
  try { await rename(from.at(-1), held); }
  catch (error) { throw error.code === 'EXDEV' ? new Refused('move_unsupported', '不在同一个磁盘，改为复制') : error; }
  try {
    enter(root, toFolder, guest);
    if (await entry(to.at(-1))) throw conflict('新位置已经有文件');
    await rename(held, to.at(-1));
    return fileState(await lstat(to.at(-1)));
  } catch (error) {
    // Back where it was; if that name is taken meanwhile, kept in the gateway's folder rather than lost.
    try { enter(root, fromFolder, guest); if (!(await entry(from.at(-1)))) await rename(held, from.at(-1)); } catch { /* Stays in staging. */ }
    throw error;
  }
}

const OPERATIONS = { scan, read, hash, place, remove, move, mkdir: async ({ root, guest, parts }) => { await folders(root, parts, guest); return { ok: true }; } };

// One request at a time, in order: the current folder belongs to the request being served.
let queue = Promise.resolve();
process.on('message', (message) => {
  queue = queue.then(async () => {
    try {
      const operation = OPERATIONS[message?.op];
      if (!operation) throw new Refused('invalid_params', '不支持这个同步操作');
      process.send({ id: message.id, ok: true, result: await operation(message.request) });
    } catch (error) {
      process.send({ id: message.id, ok: false, error: { code: error.code && typeof error.code === 'string' && !error.code.startsWith('E') ? error.code : 'sync_failed', message: error.message } });
    }
  });
});
process.on('disconnect', () => process.exit(0));

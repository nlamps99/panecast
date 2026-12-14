import { fileName } from './filePreview';
import { parseProjectFile, type ProjectFile } from './remoteFiles';
import { parseSharedLink, type SharedLink } from './sharedFiles';
import type { RpcChannel, SurfaceTarget } from './terminalSession';

export type LoadedRemoteImage = {
  uri: string;
  name: string;
  size: number;
  mimeType: string;
  width?: number;
  height?: number;
  file?: ProjectFile;
  link?: SharedLink;
};

const READ_TIMEOUT_MS = 30_000;
const LINK_TIMEOUT_MS = 90_000;
const MAX_CACHE_ENTRIES = 32;
const MAX_CACHE_CHARS = 24 * 1024 * 1024;

type ChannelImageCache = {
  entries: Map<string, { value: LoadedRemoteImage; chars: number }>;
  totalChars: number;
  inFlight: Map<string, Promise<LoadedRemoteImage>>;
};

const caches = new WeakMap<RpcChannel, ChannelImageCache>();

function cacheFor(channel: RpcChannel): ChannelImageCache {
  let cache = caches.get(channel);
  if (!cache) {
    cache = { entries: new Map(), totalChars: 0, inFlight: new Map() };
    caches.set(channel, cache);
  }
  return cache;
}

function remember(cache: ChannelImageCache, key: string, value: LoadedRemoteImage): LoadedRemoteImage {
  const existing = cache.entries.get(key);
  if (existing) {
    cache.entries.delete(key);
    cache.totalChars -= existing.chars;
  }
  const chars = value.uri.length;
  if (chars <= MAX_CACHE_CHARS) {
    cache.entries.set(key, { value, chars });
    cache.totalChars += chars;
    while ((cache.entries.size > MAX_CACHE_ENTRIES || cache.totalChars > MAX_CACHE_CHARS) && cache.entries.size > 1) {
      const oldestKey = cache.entries.keys().next().value!;
      const oldest = cache.entries.get(oldestKey)!;
      cache.entries.delete(oldestKey);
      cache.totalChars -= oldest.chars;
    }
  }
  return value;
}

function errorCode(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code ?? '');
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
};

function resolvedImageMime(name: string, reported?: string): string {
  if (reported && reported.startsWith('image/')) return reported;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_MIME[ext] ?? (reported || 'image/png');
}

function fromProjectFile(file: ProjectFile, rawExtra?: Record<string, unknown>): LoadedRemoteImage {
  const mimeType = resolvedImageMime(file.name, file.mime_type);
  return {
    uri: `data:${mimeType};base64,${file.data_base64}`,
    name: file.name,
    size: file.size,
    mimeType,
    file: { ...file, mime_type: mimeType },
    ...(typeof rawExtra?.width === 'number' ? { width: rawExtra.width } : {}),
    ...(typeof rawExtra?.height === 'number' ? { height: rawExtra.height } : {}),
  };
}

function fromSharedLink(link: SharedLink): LoadedRemoteImage {
  const mimeType = resolvedImageMime(link.name, link.type);
  return {
    uri: link.url,
    name: link.name,
    size: link.size,
    mimeType,
    link,
  };
}

export function peekCachedImage(
  channel: RpcChannel,
  target: SurfaceTarget | null,
  path: string,
  options: { shared?: boolean; fallbackSurfaceId?: string | null } = {},
): LoadedRemoteImage | null {
  const normalized = normalizeReadPath(path, Boolean(options.shared));
  if (!normalized) return null;
  const surfaceId = options.fallbackSurfaceId ?? target?.surfaceId ?? '';
  const key = options.shared ? `share\n${normalized}` : `${target?.workspaceId ?? ''}\n${surfaceId}\n${normalized}`;
  return cacheFor(channel).entries.get(key)?.value ?? null;
}

function normalizeReadPath(raw: string, shared: boolean): string | null {
  const clean = raw.trim().replace(/^file:\/\//i, '');
  if (!clean) return null;
  if (shared) {
    if (clean.startsWith('/') || clean.startsWith('~/')) return null;
    return clean.replace(/^(\.\/)+/, '');
  }
  if (clean.startsWith('/') || clean.startsWith('~/')) return clean;
  return clean.replace(/^(\.\/)+/, '');
}

/**
 * Reads an image from the paired computer (or shared folder), caching the
 * data URI or signed download link in memory so scrolling a conversation does
 * not re-fetch it. Images over `project.read`'s 4 MB cap fall back to a
 * short-lived download link (`project.file.link`).
 */
export async function loadRemoteImage(
  channel: RpcChannel,
  target: SurfaceTarget | null,
  rawPath: string,
  options: { shared?: boolean; fallbackSurfaceId?: string | null; force?: boolean } = {},
): Promise<LoadedRemoteImage> {
  const shared = Boolean(options.shared);
  const path = normalizeReadPath(rawPath, shared);
  if (!path) throw new Error(shared ? '分享窗口只能查看分享目录里的图片' : '图片路径无效');
  const surfaceId = options.fallbackSurfaceId ?? target?.surfaceId ?? '';
  if (!shared && (!target?.workspaceId || !surfaceId)) throw new Error('请先选择终端');

  const cache = cacheFor(channel);
  const key = shared ? `share\n${path}` : `${target!.workspaceId}\n${surfaceId}\n${path}`;
  if (!options.force) {
    const cached = cache.entries.get(key);
    if (cached) {
      cache.entries.delete(key);
      cache.entries.set(key, cached);
      return cached.value;
    }
    const running = cache.inFlight.get(key);
    if (running) return running;
  }

  const task = (async (): Promise<LoadedRemoteImage> => {
    if (shared) {
      try {
        const raw = await channel.call('share.file.read', { path }, READ_TIMEOUT_MS);
        return remember(cache, key, fromProjectFile(parseProjectFile(raw)));
      } catch (error) {
        if (!['too_large', 'method_not_found', 'forbidden'].includes(errorCode(error))) throw error;
        const rawLink = await channel.call('share.file.link', { path }, LINK_TIMEOUT_MS);
        return remember(cache, key, fromSharedLink(parseSharedLink(rawLink)));
      }
    }

    const params = { workspace_id: target!.workspaceId, surface_id: surfaceId, path };
    try {
      const raw = await channel.call('project.read', params, READ_TIMEOUT_MS);
      return remember(cache, key, fromProjectFile(parseProjectFile(raw), raw as Record<string, unknown>));
    } catch (error) {
      if (errorCode(error) !== 'too_large') throw error;
      const rawLink = await channel.call('project.file.link', params, LINK_TIMEOUT_MS);
      return remember(cache, key, fromSharedLink(parseSharedLink(rawLink)));
    }
  })().finally(() => {
    if (cache.inFlight.get(key) === task) cache.inFlight.delete(key);
  });

  cache.inFlight.set(key, task);
  return task;
}

/** Captures a still image of a cmux window or panel (`surface.snapshot`). */
export async function loadSurfaceSnapshot(
  channel: RpcChannel,
  target: SurfaceTarget,
  windowId?: string | null,
): Promise<LoadedRemoteImage> {
  const raw = await channel.call<Record<string, unknown>>(
    'surface.snapshot',
    {
      workspace_id: target.workspaceId,
      surface_id: target.surfaceId,
      ...(windowId ? { window_id: windowId } : {}),
    },
    READ_TIMEOUT_MS,
  );
  const parsed = parseProjectFile({
    name: typeof raw?.name === 'string' ? raw.name : fileName(target.surfaceId) || 'cmux-screen.jpg',
    mime_type: typeof raw?.mime_type === 'string' ? raw.mime_type : 'image/jpeg',
    size: typeof raw?.size === 'number' ? raw.size : 0,
    data_base64: raw?.data_base64,
  });
  return fromProjectFile(parsed, raw);
}

import { desktopBridge } from '../platform/desktop';
import type { LargeTextReader } from '../session/filePreview';
import type { FileSource } from '../session/fileTree';

/** Copies fetched onto this Mac, per source and file version, reused for a short while (folders tell no modification time). */
const copies = new WeakMap<FileSource, Map<string, { path: string; at: number }>>();
const COPY_TTL_MS = 120_000;

export function fetchedCopy(source: FileSource, key: string, now = Date.now()): string | null {
  const copy = copies.get(source)?.get(key);
  return copy && now - copy.at < COPY_TTL_MS ? copy.path : null;
}

export function keepCopy(source: FileSource, key: string, path: string, now = Date.now()): void {
  let map = copies.get(source);
  if (!map) copies.set(source, map = new Map());
  map.set(key, { path, at: now });
  while (map.size > 50) map.delete(map.keys().next().value!);
}


/** Text of a large file for a preview: read on this Mac, in place or from a copy fetched through a link (cached as for drags). */
export function largeTextReader(source: FileSource): LargeTextReader | null {
  const bridge = desktopBridge();
  if (!bridge?.readTextFile) return null;
  return async (file) => {
    let path = file.local;
    if (!path) {
      if (!bridge.fetchDragFile) return null;
      const key = `${file.path}\n${file.size ?? ''}\n${file.mtimeMs ?? ''}`;
      path = fetchedCopy(source, key);
      if (!path) {
        const link = await source.link(file.path);
        path = await bridge.fetchDragFile(link.url, link.name);
        keepCopy(source, key, path);
      }
    }
    return bridge.readTextFile!(path);
  };
}

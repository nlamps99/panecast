import { getDocumentAsync, type DocumentPickerAsset } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { EncodingType, readAsStringAsync } from 'expo-file-system/legacy';

import { encodeImage } from './attachImage';
import { AttachmentError } from './attachments';
import type { AttachmentFile } from './fileAttachments';

/** Files the person picked, and a way to remove the copies the picker made once they are sent. */
export type PickedDocuments = { files: AttachmentFile[]; release(): void };

type Reader = (uri: string, options: { encoding: EncodingType; position?: number; length?: number }) => Promise<string>;

/**
 * Any files, from the system's document picker (iPhone's 「文件」, iCloud Drive,
 * other apps' storage; Android's document picker, which needs no Google
 * services). The picker copies each one into the app's cache so it can be read;
 * `release` deletes those copies. Null when the person cancels.
 */
export async function pickDocuments(): Promise<PickedDocuments | null> {
  const result = await getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true });
  if (result.canceled || !result.assets?.length) return null;
  const assets = result.assets;
  const release = () => { for (const asset of assets) removeCopy(asset.uri); };
  try {
    return { files: assets.map((asset) => documentFile(asset)), release };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * A picked file as an attachment. It is read in pieces straight from disk, so
 * a large file never sits in memory whole; an image can still be shrunk for a
 * computer that only takes small uploads.
 */
export function documentFile(asset: DocumentPickerAsset, read: Reader = readAsStringAsync, sizeOf: (uri: string) => number | null = fileSize): AttachmentFile {
  const name = asset.name || decodeURIComponent(asset.uri.split('/').pop() ?? '') || 'file';
  // The size decides how many bytes are sent: guessing it would send part of the file.
  const size = typeof asset.size === 'number' && Number.isFinite(asset.size) && asset.size >= 0 ? asset.size : sizeOf(asset.uri);
  if (size === null) throw new AttachmentError(`无法读取“${name}”`);
  const base64 = (range?: { position: number; length: number }) =>
    read(asset.uri, { encoding: EncodingType.Base64, ...range }).catch(() => { throw new AttachmentError(`无法读取“${name}”`); });
  const mimeType = asset.mimeType || 'application/octet-stream';
  return {
    name, mimeType, size,
    readBase64: () => base64(),
    // A zero-length range would read the whole file.
    readChunk: (start, end) => (end > start ? base64({ position: start, length: end - start }) : Promise.resolve('')),
    ...(mimeType.startsWith('image/') ? { compressImage: (budget: number) => encodeImage(asset.uri, budget) } : {}),
  };
}

function fileSize(uri: string): number | null {
  try {
    const file = new File(uri);
    return file.exists ? file.size : null;
  } catch {
    return null;
  }
}

function removeCopy(uri: string) {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // The cache is the system's to clear in the end.
  }
}

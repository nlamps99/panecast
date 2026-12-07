import { getDocumentAsync } from 'expo-document-picker';

import { documentFile, pickDocuments } from '../pickDocuments';
import { uploadAttachments } from '../fileAttachments';
import type { UploadedFile } from '../attachments';
import type { RpcChannel } from '../../session/terminalSession';

const mockFiles = new Map<string, number>();
const mockDeleted: string[] = [];

jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-file-system', () => ({
  File: class {
    path: string;
    constructor(path: string) { this.path = path; }
    get exists() { return mockFiles.has(this.path); }
    get size() { return mockFiles.get(this.path) ?? 0; }
    delete() { mockDeleted.push(this.path); mockFiles.delete(this.path); }
  },
}));
jest.mock('expo-file-system/legacy', () => ({ EncodingType: { Base64: 'base64' }, readAsStringAsync: jest.fn() }));
jest.mock('../attachImage', () => ({ encodeImage: jest.fn(async () => ({ base64: 'AP+A', width: 1, height: 1, quality: 0.78 })) }));

const picker = getDocumentAsync as jest.MockedFunction<typeof getDocumentAsync>;
const asset = (overrides: Record<string, unknown> = {}) => ({ uri: 'file:///cache/DocumentPicker/a/报告.pdf', name: '报告.pdf', size: 5, mimeType: 'application/pdf', lastModified: 0, ...overrides });

beforeEach(() => { mockFiles.clear(); mockDeleted.length = 0; picker.mockReset(); });

it('reads a picked file in ranges, and an empty range without touching the disk', async () => {
  const read = jest.fn(async (_uri: string, options: { position?: number; length?: number }) => (options.length ? 'AAAA' : 'AAAAAAAA'));
  const file = documentFile(asset(), read);
  expect(file).toMatchObject({ name: '报告.pdf', mimeType: 'application/pdf', size: 5 });
  expect(file.compressImage).toBeUndefined();
  await expect(file.readChunk!(2, 5)).resolves.toBe('AAAA');
  expect(read).toHaveBeenLastCalledWith('file:///cache/DocumentPicker/a/报告.pdf', { encoding: 'base64', position: 2, length: 3 });
  await expect(file.readChunk!(5, 5)).resolves.toBe('');
  expect(read).toHaveBeenCalledTimes(1);
  await expect(file.readBase64()).resolves.toBe('AAAAAAAA');
  expect(read).toHaveBeenLastCalledWith('file:///cache/DocumentPicker/a/报告.pdf', { encoding: 'base64' });
});

it('names, types and sizes a file the picker said little about', () => {
  const file = documentFile(asset({ name: '', mimeType: undefined, size: undefined, uri: 'file:///cache/x/%E5%9B%BE.heic' }), jest.fn(), () => 42);
  expect(file).toMatchObject({ name: '图.heic', mimeType: 'application/octet-stream', size: 42 });
  expect(() => documentFile(asset({ size: undefined }), jest.fn(), () => null)).toThrow('无法读取“报告.pdf”');
  expect(documentFile(asset({ mimeType: 'image/png' }), jest.fn()).compressImage).toBeDefined();
});

it('says which file could not be read', async () => {
  const file = documentFile(asset(), jest.fn(async () => { throw new Error('ENOENT'); }));
  await expect(file.readChunk!(0, 5)).rejects.toThrow('无法读取“报告.pdf”');
});

it('returns nothing when the picker is cancelled, and removes the copies it made once released', async () => {
  picker.mockResolvedValueOnce({ canceled: true, assets: null });
  await expect(pickDocuments()).resolves.toBeNull();
  const a = asset(), b = asset({ uri: 'file:///cache/DocumentPicker/b/data.zip', name: 'data.zip', mimeType: 'application/zip' });
  mockFiles.set(a.uri, 5).set(b.uri, 5);
  picker.mockResolvedValueOnce({ canceled: false, assets: [a, b] });
  const picked = await pickDocuments();
  expect(picker).toHaveBeenLastCalledWith({ type: '*/*', multiple: true, copyToCacheDirectory: true });
  expect(picked?.files.map((file) => file.name)).toEqual(['报告.pdf', 'data.zip']);
  picked?.release();
  expect(mockDeleted).toEqual([a.uri, b.uri]);
});

it('removes the copies when one of them cannot be read', async () => {
  const a = asset(), b = asset({ uri: 'file:///cache/DocumentPicker/b/gone.bin', name: 'gone.bin', size: undefined });
  mockFiles.set(a.uri, 5);
  picker.mockResolvedValueOnce({ canceled: false, assets: [a, b] });
  await expect(pickDocuments()).rejects.toThrow('无法读取“gone.bin”');
  expect(mockDeleted).toEqual([a.uri]);
});

it('sends a picked file byte for byte as chunked uploads', async () => {
  const bytes = Buffer.alloc(200 * 1024 + 7, 0);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) % 251;
  const read = jest.fn(async (_uri: string, options: { position?: number; length?: number }) =>
    bytes.subarray(options.position ?? 0, (options.position ?? 0) + (options.length ?? bytes.length)).toString('base64'));
  const file = documentFile(asset({ name: 'data.bin', size: bytes.length, mimeType: undefined }), read);
  const received: Buffer[] = [];
  const call = jest.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'relay.info') return { max_message_bytes: 24 * 1024 * 1024, max_upload_bytes: 12 * 1024 * 1024, upload_chunk_bytes: 64 * 1024 };
    received.push(Buffer.from(String(params?.data_base64), 'base64'));
    return params?.done ? { path: '/Users/qa/Downloads/cmux-remote/data.bin', filename: 'data.bin', bytes: bytes.length } : { received: true };
  });
  const uploaded: UploadedFile[] = [];
  const count = await uploadAttachments({ call, transport: 'broker' } as unknown as RpcChannel, { workspaceId: 'ws', surfaceId: 's' }, [file],
    { progress: () => {}, uploaded: async (result) => { uploaded.push(result); }, current: () => true });
  expect(count).toBe(1);
  expect(call.mock.calls.filter(([method]) => method === 'file.upload')).toHaveLength(4);
  expect(Buffer.concat(received).equals(bytes)).toBe(true);
  expect(call).toHaveBeenLastCalledWith('file.upload', expect.objectContaining({ done: true, filename: 'data.bin', mime_type: 'application/octet-stream' }), 60000);
  expect(uploaded.map((result) => result.path)).toEqual(['/Users/qa/Downloads/cmux-remote/data.bin']);
});

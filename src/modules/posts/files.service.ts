import { randomUUID } from 'node:crypto';
import type { UploadedFile } from 'express-fileupload';
import HttpError from '../../shared/http/HttpError.ts';
import { createFileStorage, type FileStorage } from '../../shared/storage/index.ts';

export const MAX_UPLOAD_MB = 5;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

// The stored extension comes from this list, never from the client's file name. A name like
// "x.html" or "x.svg" would otherwise be served from the app's own origin and run scripts there.
const IMAGE_TYPES: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
};

// Only names this service generated (a UUID plus an extension) are ever deleted.
const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\w{1,5}$/i;

// Post pictures: validation and naming here, the bytes go to a FileStorage (local disk for now).
export class FileService {
  readonly storage: FileStorage;

  constructor(storage: FileStorage) {
    this.storage = storage;
  }

  // express-fileupload gives an array when a field has several files; only one is accepted.
  async saveFile(file: UploadedFile | UploadedFile[]): Promise<string> {
    if (Array.isArray(file)) throw new HttpError(400, 'Send one picture file');
    if (file.truncated) throw new HttpError(413, `The picture is larger than ${MAX_UPLOAD_MB} MB`);
    const extension = IMAGE_TYPES[file.mimetype];
    if (!extension) throw new HttpError(415, 'The picture must be PNG, JPEG, GIF, WebP or AVIF');
    const fileName = randomUUID() + extension;
    await this.storage.save(fileName, file);
    return fileName;
  }

  // Best effort: a missing file is fine, any other failure is logged and never fails the request.
  async removeFile(fileName: string | null | undefined): Promise<void> {
    if (typeof fileName !== 'string' || !STORED_NAME.test(fileName)) return;
    try {
      await this.storage.remove(fileName);
    } catch (err) {
      console.error(`[files] could not delete ${fileName}:`, (err as Error).message);
    }
  }
}

export default new FileService(createFileStorage());

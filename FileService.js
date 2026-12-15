import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import HttpError from './HttpError.js';

// Uploaded pictures live next to this file, not relative to the directory the server is started from.
export const STATIC_DIR = fileURLToPath(new URL('./static/', import.meta.url));
export const MAX_UPLOAD_MB = 5;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

// The stored extension comes from this list, never from the client's file name. A name like
// "x.html" or "x.svg" would otherwise be served from the app's own origin and run scripts there.
const IMAGE_TYPES = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
};

// Only names this service generated (a UUID plus an extension) are ever deleted.
const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\w{1,5}$/i;

class FileService {
  async saveFile(file) {
    if (Array.isArray(file)) throw new HttpError(400, 'Send one picture file');
    if (file.truncated) throw new HttpError(413, `The picture is larger than ${MAX_UPLOAD_MB} MB`);
    const extension = IMAGE_TYPES[file.mimetype];
    if (!extension) throw new HttpError(415, 'The picture must be PNG, JPEG, GIF, WebP or AVIF');
    const fileName = randomUUID() + extension;
    await file.mv(path.join(STATIC_DIR, fileName));
    return fileName;
  }

  // Best effort: a missing file is fine, any other failure is logged and never fails the request.
  async removeFile(fileName) {
    if (typeof fileName !== 'string' || !STORED_NAME.test(fileName)) return;
    try {
      await unlink(path.join(STATIC_DIR, fileName));
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`[files] could not delete ${fileName}:`, err.message);
    }
  }
}

export default new FileService();

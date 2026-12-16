import { randomUUID } from 'node:crypto';
import type { UploadedFile } from 'express-fileupload';
import sharp, { type Sharp } from 'sharp';
import HttpError from '../../shared/http/HttpError.ts';
import { fileStorage, type FileStorage } from '../../shared/storage/index.ts';
import { STORED_NAME } from '../../shared/storage/fileStorage.ts';

export const MAX_UPLOAD_MB = 5;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

// Every picture is decoded and encoded again (sharp), so what is stored is always a real image:
//   - the type comes from the decoded content, never from the client's mimetype or file name (a
//     file "x.png" holding HTML or SVG is refused);
//   - EXIF, GPS and other metadata are dropped (sharp keeps none unless asked), after the EXIF
//     orientation has been applied to the pixels;
//   - large photos are scaled down to MAX_SIDE, which also makes them much smaller.
// AVIF is read but stored as WebP: AVIF encoding is slow on a small CPU.
const MAX_SIDE = 2000;
// Refuse decompression bombs (a small file that decodes to a huge bitmap) before decoding.
const MAX_INPUT_PIXELS = 50_000_000;
const UNREADABLE = 'The picture must be PNG, JPEG, GIF, WebP or AVIF';

type Output = { extension: string; mimetype: string; encode: (img: Sharp) => Sharp };
const OUTPUT_FOR_INPUT: Record<string, Output> = {
  jpeg: { extension: '.jpg', mimetype: 'image/jpeg', encode: (img) => img.jpeg({ quality: 82, mozjpeg: true }) },
  png: { extension: '.png', mimetype: 'image/png', encode: (img) => img.png() },
  webp: { extension: '.webp', mimetype: 'image/webp', encode: (img) => img.webp({ quality: 80 }) },
  gif: { extension: '.gif', mimetype: 'image/gif', encode: (img) => img.gif() },
  heif: { extension: '.webp', mimetype: 'image/webp', encode: (img) => img.webp({ quality: 80 }) },
};

// A t4g.micro has 1 GB of memory: no decoded-image cache.
sharp.cache(false);

export async function reencodePicture(data: Buffer): Promise<{ data: Buffer; extension: string; mimetype: string }> {
  let meta;
  try {
    meta = await sharp(data, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new HttpError(415, UNREADABLE);
  }
  // HEIF covers AVIF; HEIC photos (also HEIF) need a codec sharp's prebuilt binaries lack and fail below.
  const output = meta.format ? OUTPUT_FOR_INPUT[meta.format] : undefined;
  if (!output) throw new HttpError(415, UNREADABLE);
  const animated = (meta.pages ?? 1) > 1;
  let img = sharp(data, { limitInputPixels: MAX_INPUT_PIXELS, animated });
  if (!animated) img = img.rotate();
  img = img.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true });
  try {
    return { data: await output.encode(img).toBuffer(), extension: output.extension, mimetype: output.mimetype };
  } catch {
    throw new HttpError(415, UNREADABLE);
  }
}

// Post pictures: validation and naming here, the bytes go to a FileStorage (local disk or S3).
export class FileService {
  readonly storage: FileStorage;

  constructor(storage: FileStorage) {
    this.storage = storage;
  }

  // express-fileupload gives an array when a field has several files; only one is accepted.
  async saveFile(file: UploadedFile | UploadedFile[]): Promise<string> {
    if (Array.isArray(file)) throw new HttpError(400, 'Send one picture file');
    if (file.truncated) throw new HttpError(413, `The picture is larger than ${MAX_UPLOAD_MB} MB`);
    const picture = await reencodePicture(file.data);
    const fileName = randomUUID() + picture.extension;
    await this.storage.save(fileName, { data: picture.data, mimetype: picture.mimetype });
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

export default new FileService(fileStorage);

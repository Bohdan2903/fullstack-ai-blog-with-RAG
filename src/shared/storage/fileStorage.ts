import type { RequestHandler, Response } from 'express';

// The names this app gives stored files: a random UUID and an extension from the image type.
// Only such names are ever deleted (files.service.ts) or looked up in S3 (s3Storage.ts).
export const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\w{1,5}$/i;
export const STORED_PATH = /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.\w{1,5}$/i;

// Uploaded files are images, but files stored before the type check may not be. nosniff keeps the
// browser on the served type, and the sandbox CSP stops any HTML among them from running scripts.
export function uploadHeaders(res: Response) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
}

// An upload as the storage needs it: the bytes and their (already validated) content type.
// express-fileupload keeps small uploads in memory (no useTempFiles), so `data` is the whole file.
export interface FileToStore {
  data: Buffer;
  mimetype: string;
}

// Where uploaded files are kept and how they are served. The posts module and app.ts only know
// this interface. A stored file is referenced by its bare name and served at /<name>, so a
// different storage changes neither the database rows nor the client:
//   LocalDiskStorage  writes to a folder and serves it with express.static (default)
//   S3Storage         a private bucket; handler() streams /<name> from it (FILE_STORAGE=s3)
export interface FileStorage {
  // Stores the file under `name` (a server-generated name, never the client's).
  save(name: string, file: FileToStore): Promise<void>;
  // Deletes `name`. A file that is already gone is not an error.
  remove(name: string): Promise<void>;
  // Express middleware, mounted at the app root, that answers GET /<name>.
  handler(): RequestHandler;
}

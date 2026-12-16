import type { RequestHandler } from 'express';

// An upload as the storage needs it: the bytes and their (already validated) content type.
// express-fileupload keeps small uploads in memory (no useTempFiles), so `data` is the whole file.
export interface FileToStore {
  data: Buffer;
  mimetype: string;
}

// Where uploaded files are kept and how they are served. The posts module and app.ts only know
// this interface. A stored file is referenced by its bare name and served at /<name>, so a
// different storage changes neither the database rows nor the client:
//   LocalDiskStorage  writes to a folder and serves it with express.static (today)
//   S3 storage        PutObject / DeleteObject; handler() redirects /<name> to the bucket or CDN URL
export interface FileStorage {
  // Stores the file under `name` (a server-generated name, never the client's).
  save(name: string, file: FileToStore): Promise<void>;
  // Deletes `name`. A file that is already gone is not an error.
  remove(name: string): Promise<void>;
  // Express middleware, mounted at the app root, that answers GET /<name>.
  handler(): RequestHandler;
}

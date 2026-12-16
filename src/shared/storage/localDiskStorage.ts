import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import express, { type RequestHandler } from 'express';
import { uploadHeaders, type FileStorage, type FileToStore } from './fileStorage.ts';

// Files in one directory on the server's disk (a Docker volume in production).
export class LocalDiskStorage implements FileStorage {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async save(name: string, file: FileToStore): Promise<void> {
    await writeFile(path.join(this.dir, name), file.data);
  }

  async remove(name: string): Promise<void> {
    try {
      await unlink(path.join(this.dir, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  handler(): RequestHandler {
    return express.static(this.dir, { setHeaders: uploadHeaders });
  }
}

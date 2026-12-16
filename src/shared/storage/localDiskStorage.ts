import { unlink } from 'node:fs/promises';
import path from 'node:path';
import type { FileStorage, StoredFile } from './fileStorage.ts';

// Files in one directory on the server's disk, served by express.static (see app.ts).
export class LocalDiskStorage implements FileStorage {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async save(name: string, file: StoredFile): Promise<void> {
    await file.mv(path.join(this.dir, name));
  }

  async remove(name: string): Promise<void> {
    try {
      await unlink(path.join(this.dir, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}

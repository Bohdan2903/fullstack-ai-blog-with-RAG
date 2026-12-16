import { STATIC_DIR } from '../../config/paths.ts';
import type { FileStorage } from './fileStorage.ts';
import { LocalDiskStorage } from './localDiskStorage.ts';

export type { FileStorage, StoredFile } from './fileStorage.ts';

// The storage used by the app. Local disk today; an S3 implementation would be chosen here
// (for example by a FILE_STORAGE=s3 setting) and nothing else would change.
export function createFileStorage(): FileStorage {
  return new LocalDiskStorage(STATIC_DIR);
}

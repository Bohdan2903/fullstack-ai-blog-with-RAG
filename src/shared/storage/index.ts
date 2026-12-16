import { STATIC_DIR } from '../../config/paths.ts';
import type { FileStorage } from './fileStorage.ts';
import { LocalDiskStorage } from './localDiskStorage.ts';

export type { FileStorage, FileToStore } from './fileStorage.ts';

// The one storage the app uses, for saving (files.service.ts) and serving (app.ts). Local disk
// today; an S3 implementation of FileStorage would be chosen here (for example by a
// FILE_STORAGE=s3 setting), and the callers stay as they are.
export const fileStorage: FileStorage = new LocalDiskStorage(STATIC_DIR);

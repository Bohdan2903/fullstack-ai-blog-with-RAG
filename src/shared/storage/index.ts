import { S3Client } from '@aws-sdk/client-s3';
import { STATIC_DIR } from '../../config/paths.ts';
import type { FileStorage } from './fileStorage.ts';
import { LocalDiskStorage } from './localDiskStorage.ts';
import { S3Storage } from './s3Storage.ts';

export type { FileStorage, FileToStore } from './fileStorage.ts';

// The one storage the app uses, for saving (files.service.ts) and serving (app.ts):
//   FILE_STORAGE unset or "local"  the static/ folder (development, tests, CI)
//   FILE_STORAGE=s3                a private bucket: S3_BUCKET and S3_REGION required. A missing
//                                  setting stops the server at start instead of quietly using the
//                                  disk, where the pictures would vanish with the container.
function storageFromEnv(): FileStorage {
  const kind = (process.env.FILE_STORAGE ?? '').trim().toLowerCase();
  if (kind === '' || kind === 'local') return new LocalDiskStorage(STATIC_DIR);
  if (kind !== 's3') throw new Error(`FILE_STORAGE must be "local" or "s3", got "${kind}"`);
  const bucket = process.env.S3_BUCKET?.trim();
  const region = process.env.S3_REGION?.trim();
  if (!bucket || !region) throw new Error('FILE_STORAGE=s3 needs S3_BUCKET and S3_REGION');
  return new S3Storage({ bucket, client: new S3Client({ region }) });
}

export const fileStorage: FileStorage = storageFromEnv();

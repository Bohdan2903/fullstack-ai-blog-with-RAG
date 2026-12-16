import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { RequestHandler } from 'express';
import { STORED_PATH, uploadHeaders, type FileStorage, type FileToStore } from './fileStorage.ts';

// Files in a private S3 bucket. They are still served at /<name> on the site's own origin: this
// handler streams them from the bucket, so the bucket needs no public access, no CORS, and the
// client, Caddy and the security headers stay the same as with the local disk.
//
// Credentials come from the default AWS chain: on EC2 the instance role (through IMDSv2), never
// keys in the environment.

// Only `send` is used, so tests pass a fake.
export type S3Sender = Pick<S3Client, 'send'>;

// Stored names are random UUIDs that never change, so browsers and Caddy may keep them for a year.
const CACHE_FOREVER = 'public, max-age=31536000, immutable';

// GetObject on a missing key answers NoSuchKey, or AccessDenied (403) when the role may not list
// the bucket. Both mean "no such picture".
function isMissing(err: unknown): boolean {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404 || e?.$metadata?.httpStatusCode === 403;
}

export class S3Storage implements FileStorage {
  readonly bucket: string;
  private client: S3Sender;

  constructor({ bucket, client }: { bucket: string; client: S3Sender }) {
    this.bucket = bucket;
    this.client = client;
  }

  async save(name: string, file: FileToStore): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: name, Body: file.data, ContentType: file.mimetype, CacheControl: CACHE_FOREVER }),
    );
  }

  // S3 answers success for a key that does not exist.
  async remove(name: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: name }));
  }

  // Mounted at the app root, before /api: anything that is not GET/HEAD of a stored name goes on
  // at once, so API requests never reach S3.
  handler(): RequestHandler {
    return async (req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || !STORED_PATH.test(req.path)) {
        next();
        return;
      }
      const key = req.path.slice(1);
      let object;
      try {
        object = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      } catch (err) {
        if (isMissing(err)) {
          next();
          return;
        }
        next(err);
        return;
      }
      uploadHeaders(res);
      res.setHeader('Content-Type', object.ContentType || 'application/octet-stream');
      res.setHeader('Cache-Control', CACHE_FOREVER);
      if (object.ContentLength !== undefined) res.setHeader('Content-Length', String(object.ContentLength));
      if (object.ETag) res.setHeader('ETag', object.ETag);
      const body = object.Body as Readable | undefined;
      if (req.method === 'HEAD' || !body) {
        body?.destroy?.();
        res.end();
        return;
      }
      try {
        await pipeline(body, res);
      } catch (err) {
        // The client went away, or S3 broke off mid-stream: headers are already sent.
        if (!res.headersSent) next(err);
        else res.destroy(err as Error);
      }
    };
  }
}

// S3Storage against a fake S3 client: what it sends to S3 and how it serves pictures. No bucket and
// no AWS credentials are involved.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import type { Server } from 'node:http';
import express from 'express';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { S3Storage, type S3Sender } from '../src/shared/storage/s3Storage.ts';

const NAME = '0b4a4c1e-5f6a-4b7c-8d9e-0f1a2b3c4d5e.png';

// A bucket in a Map; every command is recorded.
function fakeS3() {
  const objects = new Map<string, { body: Buffer; type: string }>();
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const client = {
    async send(command: { input: Record<string, unknown> }) {
      sent.push({ name: command.constructor.name, input: command.input });
      const key = String(command.input.Key);
      if (command instanceof PutObjectCommand) {
        objects.set(key, { body: command.input.Body as Buffer, type: String(command.input.ContentType) });
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        objects.delete(key);
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const object = objects.get(key);
        if (!object) throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
        return { Body: Readable.from(object.body), ContentType: object.type, ContentLength: object.body.length, ETag: '"etag-1"' };
      }
      throw new Error(`unexpected command ${command.constructor.name}`);
    },
  };
  return { client: client as unknown as S3Sender, objects, sent };
}

let s3: ReturnType<typeof fakeS3>;
let storage: S3Storage;
let server: Server;
let url: string;

beforeEach(async () => {
  s3 = fakeS3();
  storage = new S3Storage({ bucket: 'posts-ai-uploads-test', client: s3.client });
  const app = express();
  app.use(storage.handler());
  app.get('/api/posts', (_req, res) => {
    res.json([]);
  });
  app.use((_req, res) => {
    res.status(404).end();
  });
  server = app.listen(0);
  await once(server, 'listening');
  const address = server.address();
  url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('S3Storage', () => {
  test('save puts the object with its type; remove deletes it; removing a missing key is fine', async () => {
    await storage.save(NAME, { data: Buffer.from('png-bytes'), mimetype: 'image/png' });
    const [put] = s3.sent;
    assert.equal(put?.name, 'PutObjectCommand');
    assert.deepEqual(
      { ...put?.input, Body: String(put?.input.Body) },
      { Bucket: 'posts-ai-uploads-test', Key: NAME, Body: 'png-bytes', ContentType: 'image/png', CacheControl: 'public, max-age=31536000, immutable' },
    );
    await storage.remove(NAME);
    await storage.remove(NAME);
    assert.equal(s3.objects.size, 0);
  });

  test('GET /<name> streams the picture from the bucket with the security and cache headers', async () => {
    await storage.save(NAME, { data: Buffer.from('png-bytes'), mimetype: 'image/png' });
    const res = await fetch(`${url}/${NAME}`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'png-bytes');
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(res.headers.get('etag'), '"etag-1"');

    const head = await fetch(`${url}/${NAME}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '9');
  });

  test('a missing picture is a 404; API paths and other names never reach S3', async () => {
    assert.equal((await fetch(`${url}/${NAME}`)).status, 404);
    s3.sent.length = 0;
    assert.equal((await fetch(`${url}/api/posts`)).status, 200);
    assert.equal((await fetch(`${url}/index.html`)).status, 404);
    assert.equal((await fetch(`${url}/uploads/${NAME}`)).status, 404, 'only names at the root');
    assert.equal((await fetch(`${url}/${NAME}`, { method: 'POST' })).status, 404);
    assert.deepEqual(s3.sent, [], 'no S3 call for anything but GET/HEAD of a stored name');
  });

  test('an S3 failure other than a missing key is a 500, not a silent 404', async () => {
    const failing = new S3Storage({
      bucket: 'b',
      client: { send: async () => Promise.reject(Object.assign(new Error('Service Unavailable'), { $metadata: { httpStatusCode: 503 } })) } as unknown as S3Sender,
    });
    const app = express();
    app.use(failing.handler());
    app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).end();
    });
    const other = app.listen(0);
    await once(other, 'listening');
    const address = other.address();
    const res = await fetch(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/${NAME}`);
    assert.equal(res.status, 500);
    other.closeAllConnections();
    await new Promise<void>((resolve) => other.close(() => resolve()));
  });
});

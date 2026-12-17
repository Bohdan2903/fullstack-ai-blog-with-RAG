// Posts CRUD over HTTP, the vector index kept in sync with the posts, picture uploads, error
// responses, and the deployment hooks (health and TRUST_PROXY). Post model methods are stubbed, so
// no MongoDB is needed. Indexing runs against an in-memory vector store and the fake embeddings.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, unlinkSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import type { TestContext } from 'node:test';
import Post from '../src/modules/posts/post.model.ts';
import { drainIndexing } from '../src/modules/posts/indexQueue.ts';
import { createApp } from '../src/app.ts';
import { createIndexer } from '../src/modules/ai/rag/indexer.ts';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.ts';
import {
  FakeEmbeddings,
  baseEnv,
  startApp,
  fakeMongoDoc,
  fakeQuery,
  mockModel,
  postJson,
  readJson,
  setEnv,
  tokenFor,
  ALICE,
  BOB,
  ADMIN,
} from './fakes.ts';
import type { TestApp } from './fakes.ts';

const STATIC_DIR = path.resolve('static');

const longContent = Array.from(
  { length: 40 },
  (_, i) => `Paragraph ${i}: the garden grows tomatoes, basil and beans in early summer.`,
).join(' ');

interface ErrorBody {
  message: string;
}

interface Changes {
  title?: string;
  content?: string;
  author?: string;
  picture?: string;
  tags?: string[];
}

interface PostStore {
  created: Record<string, unknown> | null;
  update: Record<string, unknown>;
  changes: Changes;
}

let restoreEnv: () => void;
let app: TestApp;
let vectorStore: MemoryVectorStore;
// Alice's token: the mocked posts below are hers unless a test says otherwise.
let token: string;
const auth = (t = token) => ({ authorization: `Bearer ${t}` });

beforeEach(async () => {
  restoreEnv = baseEnv();
  token = await tokenFor(ALICE);
  vectorStore = new MemoryVectorStore();
  const indexer = createIndexer({ vectorStore, embeddings: new FakeEmbeddings(), chunkSize: 800, chunkOverlap: 100 });
  app = await startApp({ indexer });
});

afterEach(async () => {
  await app.close();
  restoreEnv();
});

const chunksFor = (postId: unknown) => vectorStore.records.filter((r) => r.postId === String(postId));

// Stubs the Post statics the routes call. `changes` is what a PUT sets; `update` is the raw second
// argument, so a test can see that only $set reaches the database.
function mockPostMethods(
  t: TestContext,
  overrides: {
    id?: mongoose.Types.ObjectId;
    oldPicture?: string;
    updateReturnsNull?: boolean;
    deleteReturnsNull?: boolean;
    // The owner of the existing post: Alice by default, null for a legacy post without one.
    authorId?: string | null;
  } = {},
): PostStore {
  const store: PostStore = { created: null, update: {}, changes: {} };
  const owner = overrides.authorId === undefined ? { authorId: ALICE.id } : overrides.authorId ? { authorId: overrides.authorId } : {};
  mockModel(t, Post, 'create', async (doc: Record<string, unknown>) => {
    store.created = doc;
    return fakeMongoDoc({ _id: overrides.id ?? new mongoose.Types.ObjectId(), ...doc });
  });
  mockModel(t, Post, 'findByIdAndUpdate', async (id: unknown, update: { $set?: Changes }) => {
    store.update = update;
    store.changes = update.$set ?? {};
    if (overrides.updateReturnsNull) return null;
    return fakeMongoDoc({ _id: id, author: 'Alice', ...owner, title: 'Old', content: 'old', ...update.$set });
  });
  mockModel(t, Post, 'findById', async (id: unknown) =>
    fakeMongoDoc({ _id: id, author: 'Alice', ...owner, title: 'Old', content: 'old', picture: overrides.oldPicture }),
  );
  mockModel(t, Post, 'findByIdAndDelete', async (id: unknown) => {
    if (overrides.deleteReturnsNull) return null;
    return fakeMongoDoc({ _id: id, author: 'Alice', ...owner, title: 'T', content: 'C', picture: overrides.oldPicture });
  });
  return store;
}

// Writes a file into static/ as if it had been uploaded earlier, and removes it after the test.
function storedPicture(t: TestContext, extension = '.png') {
  const name = `${randomUUID()}${extension}`;
  const file = path.join(STATIC_DIR, name);
  writeFileSync(file, 'old-bytes');
  t.after(() => existsSync(file) && unlinkSync(file));
  return { name, file };
}

// Real images: uploads are decoded and encoded again (files.service.ts).
const PNG = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#c33' } }).png().toBuffer();
// A JPEG with GPS EXIF, which must not survive the upload.
const JPEG_WITH_GPS = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#3c3' } })
  .withExif({ IFD0: { Copyright: 'someone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '59/1 20/1 0/1' } })
  .jpeg()
  .toBuffer();

function pictureForm(
  fields: Record<string, string>,
  { type = 'image/png', fileName = 'photo.png', bytes = PNG as Buffer | string } = {},
): FormData {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('picture', new Blob([Buffer.from(bytes)], { type }), fileName);
  return form;
}

// Every file in static/ except .gitkeep, to check that a rejected upload left nothing behind.
const staticFiles = () => readdirSync(STATIC_DIR).filter((f) => f !== '.gitkeep').sort();

describe('AC-1 to AC-4 the vector index follows the posts', () => {
  test('create indexes chunks; update re-indexes; delete removes only that post\'s chunks', async (t) => {
    const id = new mongoose.Types.ObjectId();
    mockPostMethods(t, { id });
    const created = await postJson(app.url, '/api/posts', 'POST', { author: 'Ann', title: 'Garden', content: longContent.slice(0, 2000) }, token);
    assert.equal(created.status, 201);
    assert.equal((await readJson<{ title: string }>(created)).title, 'Garden');
    // Indexing runs in the background (indexQueue.ts), after the response.
    await drainIndexing();
    assert.ok(chunksFor(id).length >= 2, `got ${chunksFor(id).length} chunks`);
    for (const c of chunksFor(id)) assert.equal(c.embedding.length, 384);
    // The author filter of the RAG (by user id) needs the owner on every chunk.
    for (const c of chunksFor(id)) assert.equal(c.authorId, ALICE.id);

    const before = chunksFor(id).length;
    const shortContent = 'Short note about basil.';
    const updated = await postJson(app.url, `/api/posts/${String(id)}`, 'PUT', { content: shortContent }, token);
    assert.equal(updated.status, 200);
    await drainIndexing();
    assert.deepEqual(
      chunksFor(id).map((c) => c.text),
      [shortContent],
      'only the new content is indexed',
    );
    assert.ok(chunksFor(id).length < before);

    // A second post must survive the delete of the first.
    const otherId = new mongoose.Types.ObjectId();
    mockPostMethods(t, { id: otherId });
    await postJson(app.url, '/api/posts', 'POST', { author: 'Bob', title: 'O', content: 'other post text' }, token);
    await drainIndexing();
    assert.equal(chunksFor(otherId).length, 1);
    const deleted = await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE', headers: auth() });
    assert.equal(deleted.status, 200);
    await drainIndexing();
    assert.equal(chunksFor(id).length, 0);
    assert.equal(chunksFor(otherId).length, 1);
  });

  test('the response does not wait for indexing; a delete during a run waits for it', async (t) => {
    await app.close();
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = {
      indexPost: async () => 1,
      reindexPost: async () => {
        log.push('index start');
        await gate;
        log.push('index end');
        return 1;
      },
      removePost: async () => {
        log.push('remove');
      },
      reindexAll: async () => ({ posts: 0, chunks: 0 }),
    };
    app = await startApp({ indexer: slow });
    const id = new mongoose.Types.ObjectId();
    mockPostMethods(t, { id });
    const created = await postJson(app.url, '/api/posts', 'POST', { title: 'T', content: 'C' }, token);
    assert.equal(created.status, 201, 'answered while the index job is still running');
    assert.equal((await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE', headers: auth() })).status, 200);
    release();
    await drainIndexing();
    // The delete replaces the post's queued job, but only once the run it interrupted is over,
    // so the removal can never be overtaken by the indexing it followed.
    assert.deepEqual(log, ['index start', 'index end', 'remove'], 'the remove waits for the index');
  });

  test('an indexer failure does not change the write responses; the error is logged', async (t) => {
    await app.close();
    const failing = {
      indexPost: async () => {
        throw new Error('embedder exploded');
      },
      reindexPost: async () => {
        throw new Error('embedder exploded');
      },
      removePost: async () => {
        throw new Error('vector store down');
      },
      reindexAll: async () => {
        throw new Error('embedder exploded');
      },
    };
    app = await startApp({ indexer: failing });
    const errors = t.mock.method(console, 'error', (..._args: unknown[]) => {});
    mockPostMethods(t);

    const created = await postJson(app.url, '/api/posts', 'POST', { author: 'Ann', title: 'Safe', content: 'Body text.' }, token);
    assert.equal(created.status, 201);
    assert.equal((await readJson<{ title: string }>(created)).title, 'Safe');
    await drainIndexing();
    assert.ok(
      errors.mock.calls.some((c) => String(c.arguments[0]).includes('[ai-index] upsert for post')),
      'index failure is logged',
    );

    const id = new mongoose.Types.ObjectId();
    assert.equal((await postJson(app.url, `/api/posts/${String(id)}`, 'PUT', { title: 'New' }, token)).status, 200);
    assert.equal((await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE', headers: auth() })).status, 200);
  });
});

describe('lookup and update errors', () => {
  test('GET /:id returns 404 for an unknown post and 400 for a malformed id', async (t) => {
    mockModel(t, Post, 'findById', async () => null);
    const missing = await fetch(`${app.url}/api/posts/${new mongoose.Types.ObjectId()}`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await readJson(missing), { message: 'Post not found' });

    const cast = Object.assign(new Error('Cast to ObjectId failed'), { name: 'CastError' });
    mockModel(t, Post, 'findById', async () => {
      throw cast;
    });
    assert.equal((await fetch(`${app.url}/api/posts/not-an-id`)).status, 400);
  });

  test('PUT for an unknown id returns 404; the old form (PUT /api/posts, _id in the body) still works for now', async (t) => {
    const noId = await postJson(app.url, '/api/posts', 'PUT', { title: 'no id' }, token);
    assert.equal(noId.status, 400);
    assert.ok((await readJson<ErrorBody>(noId)).message);
    const id = new mongoose.Types.ObjectId();
    mockPostMethods(t, { id });
    assert.equal((await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), title: 'Old page' }, token)).status, 200);

    mockPostMethods(t, { updateReturnsNull: true });
    const unknown = await postJson(app.url, `/api/posts/${new mongoose.Types.ObjectId()}`, 'PUT', {}, token);
    assert.equal(unknown.status, 404);
  });
});

describe('only title, content and tags are writable', () => {
  test('PUT drops operators, _id, picture and unknown fields; POST stores only the post fields', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id });
    const put = await postJson(app.url, `/api/posts/${id}`, 'PUT', {
      _id: String(new mongoose.Types.ObjectId()),
      title: 'Kept',
      $rename: { content: 'hidden' },
      $inc: { __v: 5 },
      $unset: { author: '' },
      picture: '../secret.txt',
      role: 'admin',
    }, token);
    assert.equal(put.status, 200);
    assert.deepEqual(Object.keys(store.update), ['$set'], 'only $set reaches the database');
    assert.deepEqual(store.changes, { title: 'Kept' });

    const post = mockPostMethods(t);
    const created = await postJson(app.url, '/api/posts', 'POST', {
      _id: '65a000000000000000000099',
      author: 'Ann',
      title: 'T',
      content: 'C',
      picture: 'someone-else.png',
      $where: 'sleep(1000)',
    }, token);
    assert.equal(created.status, 201);
    assert.deepEqual(post.created, { title: 'T', content: 'C', author: 'Alice', authorId: ALICE.id }, 'the author is the caller');
  });

  test('empty, missing or non-text fields are 400 with a message per field, and nothing is written', async (t) => {
    const store = mockPostMethods(t, { id: new mongoose.Types.ObjectId() });
    const empty = await postJson(app.url, '/api/posts', 'POST', { title: '   ', tags: 'a,b,c,d,e,f' }, token);
    assert.equal(empty.status, 400);
    assert.deepEqual((await readJson<{ errors: { field: string; message: string }[] }>(empty)).errors, [
      { field: 'title', message: 'Title is required' },
      { field: 'content', message: 'Content is required' },
      { field: 'tags', message: 'A post can have at most 5 tags' },
    ]);
    const operator = await postJson(app.url, `/api/posts/${String(new mongoose.Types.ObjectId())}`, 'PUT', { title: { $gt: '' } }, token);
    assert.equal(operator.status, 400);
    assert.equal((await postJson(app.url, '/api/posts', 'PUT', { _id: { $ne: null }, title: 'x' }, token)).status, 400);
    assert.equal(store.created, null);
    assert.deepEqual(store.changes, {});
  });
});

describe('permissions', () => {
  test('writing without a login is 401 and changes nothing', async (t) => {
    const store = mockPostMethods(t);
    const id = String(new mongoose.Types.ObjectId());
    const results = [
      await postJson(app.url, '/api/posts', 'POST', { title: 'T', content: 'C' }),
      await postJson(app.url, `/api/posts/${id}`, 'PUT', { title: 'T' }),
      await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE' }),
      await postJson(app.url, '/api/posts', 'POST', { title: 'T', content: 'C' }, 'not-a-token'),
    ];
    assert.deepEqual(results.map((r) => r.status), [401, 401, 401, 401]);
    assert.deepEqual(await readJson(results[0] as Response), { message: 'Authentication required' });
    assert.equal(store.created, null);
    assert.deepEqual(store.changes, {});
  });

  test("another user's post: 403 for edit and delete, and a refused upload leaves no file", async (t) => {
    const before = staticFiles();
    const store = mockPostMethods(t);
    const deleteCall = t.mock.fn();
    const bob = await tokenFor(BOB);
    const id = String(new mongoose.Types.ObjectId());
    const edit = await fetch(`${app.url}/api/posts/${id}`, { method: 'PUT', body: pictureForm({ title: 'Mine now' }), headers: auth(bob) });
    assert.equal(edit.status, 403);
    assert.deepEqual(await readJson(edit), { message: 'You can only change your own posts' });
    mockModel(t, Post, 'findByIdAndDelete', deleteCall);
    assert.equal((await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE', headers: auth(bob) })).status, 403);
    assert.deepEqual(store.changes, {});
    assert.equal(deleteCall.mock.callCount(), 0);
    assert.deepEqual(staticFiles(), before);
  });

  test("an admin edits and deletes any post, keeping its author; legacy posts without an owner are admin-only", async (t) => {
    const admin = await tokenFor(ADMIN);
    const id = String(new mongoose.Types.ObjectId());
    const store = mockPostMethods(t);
    const edited = await postJson(app.url, `/api/posts/${id}`, 'PUT', { title: 'Fixed typo' }, admin);
    assert.equal(edited.status, 200);
    assert.deepEqual(store.changes, { title: 'Fixed typo' }, 'author and authorId are not touched');
    assert.equal((await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE', headers: auth(admin) })).status, 200);

    mockPostMethods(t, { authorId: null });
    assert.equal((await postJson(app.url, `/api/posts/${id}`, 'PUT', { title: 'x' }, token)).status, 403, 'a user cannot claim a legacy post');
    assert.equal((await postJson(app.url, `/api/posts/${id}`, 'PUT', { title: 'x' }, admin)).status, 200);
  });
});

describe('picture uploads', () => {
  test('a PUT with a picture stores it re-encoded, typed by its content, without EXIF or GPS', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id });
    assert.ok((await sharp(JPEG_WITH_GPS).metadata()).exif, 'the fixture has EXIF');
    // The client claims PNG and an .html name: the content (JPEG) decides.
    const form = pictureForm({ title: 'With picture' }, { type: 'image/png', fileName: 'photo.html', bytes: JPEG_WITH_GPS });
    const res = await fetch(`${app.url}/api/posts/${id}`, { method: 'PUT', body: form, headers: auth() });
    assert.equal(res.status, 200);
    const body = await readJson<{ picture?: string }>(res);
    const picture = store.changes.picture ?? '';
    const file = path.join(STATIC_DIR, picture);
    t.after(() => existsSync(file) && unlinkSync(file));
    assert.match(picture, /^[0-9a-f-]{36}\.jpg$/, 'extension comes from the content, not the type or file name');
    assert.equal(body.picture, picture);
    const stored = await sharp(readFileSync(file)).metadata();
    assert.equal(stored.format, 'jpeg');
    assert.equal(stored.exif, undefined, 'EXIF (with GPS) is gone');
    assert.deepEqual([stored.width, stored.height], [4, 3]);
    assert.equal(store.changes.title, 'With picture');
  });

  test('HTML and SVG are rejected with 415 and nothing is stored, whatever type the client claims', async (t) => {
    const before = staticFiles();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>alert(1)</script></svg>';
    for (const [type, bytes] of [['text/html', '<h1>hi</h1>'], ['image/png', '<h1>hi</h1>'], ['image/svg+xml', svg], ['image/png', svg]] as const) {
      const store = mockPostMethods(t);
      const form = pictureForm({ author: 'Ann', title: 'T', content: 'C' }, { type, fileName: 'x.png', bytes });
      const res = await fetch(`${app.url}/api/posts`, { method: 'POST', body: form, headers: auth() });
      assert.equal(res.status, 415, type);
      assert.match((await readJson<ErrorBody>(res)).message, /PNG, JPEG/);
      assert.equal(store.created, null, 'no post is created');
    }
    assert.deepEqual(staticFiles(), before);
  });

  test('a file over the size limit is rejected with 413 and nothing is stored', async (t) => {
    const before = staticFiles();
    mockPostMethods(t);
    const form = pictureForm({ author: 'Ann', title: 'T', content: 'C' }, { bytes: 'x'.repeat(5 * 1024 * 1024 + 1) });
    const res = await fetch(`${app.url}/api/posts`, { method: 'POST', body: form, headers: auth() });
    assert.equal(res.status, 413);
    assert.match((await readJson<ErrorBody>(res)).message, /larger than 5 MB/);
    assert.deepEqual(staticFiles(), before);
  });

  test('replacing the picture deletes the old file', async (t) => {
    const old = storedPicture(t);
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id, oldPicture: old.name });
    const res = await fetch(`${app.url}/api/posts/${id}`, { method: 'PUT', body: pictureForm({}), headers: auth() });
    assert.equal(res.status, 200);
    const fresh = path.join(STATIC_DIR, store.changes.picture ?? '');
    t.after(() => existsSync(fresh) && unlinkSync(fresh));
    assert.ok(existsSync(fresh), 'the new file is stored');
    assert.equal(existsSync(old.file), false, 'the old file is gone');
  });

  test('an edit without a file keeps the stored picture', async (t) => {
    const old = storedPicture(t);
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id, oldPicture: old.name });
    const res = await postJson(app.url, `/api/posts/${String(id)}`, 'PUT', { title: 'Only the title' }, token);
    assert.equal(res.status, 200);
    assert.equal('picture' in store.changes, false);
    assert.ok(existsSync(old.file), 'the picture is still there');
  });

  test('deleting a post deletes its picture', async (t) => {
    const old = storedPicture(t);
    mockPostMethods(t, { oldPicture: old.name });
    const res = await fetch(`${app.url}/api/posts/${new mongoose.Types.ObjectId()}`, { method: 'DELETE', headers: auth() });
    assert.equal(res.status, 200);
    assert.equal(existsSync(old.file), false);
  });

  test('static files are served with nosniff and a sandbox CSP', async (t) => {
    const old = storedPicture(t);
    const res = await fetch(`${app.url}/${old.name}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy') ?? '', /sandbox/);
    await res.text();
  });
});

describe('error responses', () => {
  test('an unexpected error returns a generic 500; the detail is only logged', async (t) => {
    const errors = t.mock.method(console, 'error', (..._args: unknown[]) => {});
    mockModel(t, Post, 'find', () =>
      fakeQuery(() => {
        throw new Error('connection to db-internal-7:27017 refused');
      }),
    );
    const res = await fetch(`${app.url}/api/posts`);
    assert.equal(res.status, 500);
    assert.deepEqual(await readJson(res), { message: 'Internal server error' });
    assert.ok(errors.mock.calls.some((c) => /^\[error\] GET \/api\/posts: .*db-internal-7/.test(String(c.arguments[0]))));
  });

  test('malformed JSON returns 400 and an unknown /api route returns 404, both as JSON', async () => {
    const bad = await fetch(`${app.url}/api/posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"title":',
    });
    assert.equal(bad.status, 400);
    assert.deepEqual(await readJson(bad), { message: 'Invalid JSON body' });

    const unknown = await fetch(`${app.url}/api/nope`);
    assert.equal(unknown.status, 404);
    assert.deepEqual(await readJson(unknown), { message: 'Not found' });
  });
});

describe('deployment hooks', () => {
  async function getHealth(options?: Parameters<typeof createApp>[0], path = '/api/health') {
    const server = createApp(options).listen(0);
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('server has no port');
    try {
      const res = await fetch(`http://127.0.0.1:${address.port}${path}`);
      return { status: res.status, body: await readJson<Record<string, string>>(res) };
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  test('GET /api/health checks MongoDB and PostgreSQL; /api/health/live only the MongoDB connection', async (t) => {
    t.mock.method(console, 'warn', () => {});
    let pings = 0;
    const pgUp = async () => {
      pings++;
    };
    const pgDown = async () => {
      throw new Error('connection refused');
    };
    assert.deepEqual(await getHealth({ isMongoReady: () => false, pingPostgres: pgUp }), {
      status: 503,
      body: { status: 'unavailable', mongo: 'down', postgres: 'up' },
    });
    assert.deepEqual(await getHealth({ isMongoReady: () => true, pingPostgres: pgDown }), {
      status: 503,
      body: { status: 'unavailable', mongo: 'up', postgres: 'down' },
    });
    assert.deepEqual(await getHealth({ isMongoReady: () => true, pingPostgres: pgUp }), {
      status: 200,
      body: { status: 'ok', mongo: 'up', postgres: 'up' },
    });
    assert.equal(pings, 2);

    // The Docker healthcheck: no PostgreSQL query, so an idle Neon compute can suspend.
    const live = await getHealth({ isMongoReady: () => true, pingPostgres: pgUp }, '/api/health/live');
    assert.deepEqual(live, { status: 200, body: { status: 'ok', mongo: 'up' } });
    assert.equal(pings, 2, 'live did not ping PostgreSQL');
    assert.equal((await getHealth({ isMongoReady: () => false }, '/api/health/live')).status, 503);
  });

  test('GET /api/health answers 503 when PostgreSQL does not answer in time', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const hanging = { isMongoReady: () => true, pingPostgres: () => new Promise<void>(() => {}), postgresTimeoutMs: 50 };
    assert.deepEqual(await getHealth(hanging), { status: 503, body: { status: 'unavailable', mongo: 'up', postgres: 'down' } });
  });

  test('TRUST_PROXY: unset or empty keeps Express defaults; a hop count, boolean or address list is parsed', () => {
    const trustProxyWith = (value: string | undefined) => {
      const restore = setEnv({ TRUST_PROXY: value });
      try {
        return createApp().get('trust proxy');
      } finally {
        restore();
      }
    };
    assert.equal(trustProxyWith(undefined), false);
    assert.equal(trustProxyWith(''), false);
    assert.equal(trustProxyWith('1'), 1);
    assert.equal(trustProxyWith('true'), true);
    assert.equal(trustProxyWith('false'), false);
    assert.equal(trustProxyWith('loopback, uniquelocal'), 'loopback, uniquelocal');
  });
});

describe('body size', () => {
  test('a post at the 100 000 character limit in Cyrillic is accepted as JSON (2 bytes a character)', async (t) => {
    const store = mockPostMethods(t);
    const content = 'ж'.repeat(100_000);
    const res = await postJson(app.url, '/api/posts', 'POST', { title: 'Длинный пост', content }, token);
    assert.equal(res.status, 201);
    assert.equal((store.created?.content as string).length, 100_000);
  });
});

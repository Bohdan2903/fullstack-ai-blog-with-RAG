import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, unlinkSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import mongoose from 'mongoose';
import Post from '../src/modules/posts/post.model.ts';
import { createIndexer } from '../src/modules/ai/rag/indexer.js';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.js';
import { FakeEmbeddings, baseEnv, startApp, fakeMongoDoc, fakeQuery, postJson } from './fakes.js';

// Posts CRUD over HTTP. Post model methods are stubbed, so no MongoDB is needed.
// Indexing runs against an in-memory vector store and the fake embeddings.

const STATIC_DIR = path.resolve('static');

const longContent = Array.from(
  { length: 40 },
  (_, i) => `Paragraph ${i}: the garden grows tomatoes, basil and beans in early summer.`,
).join(' ');

let restoreEnv;
let app;
let vectorStore;
let indexerErrors;

beforeEach(async () => {
  restoreEnv = baseEnv();
  vectorStore = new MemoryVectorStore();
  const indexer = createIndexer({ vectorStore, embeddings: new FakeEmbeddings(), chunkSize: 800, chunkOverlap: 100 });
  app = await startApp({ indexer });
});

afterEach(async () => {
  await app.close();
  restoreEnv();
});

const chunksFor = (postId) => vectorStore.records.filter((r) => r.postId === String(postId));

function mockPostMethods(t, overrides = {}) {
  const store = { created: null, changes: null };
  t.mock.method(Post, 'create', async (doc) => {
    store.created = doc;
    return fakeMongoDoc({ _id: overrides.id ?? new mongoose.Types.ObjectId(), ...doc });
  });
  // `update` is the raw second argument; `changes` is what it sets.
  t.mock.method(Post, 'findByIdAndUpdate', async (id, update) => {
    store.update = update;
    store.changes = update.$set;
    if (overrides.updateReturnsNull) return null;
    return fakeMongoDoc({ _id: id, author: 'Ann', title: 'Old', content: 'old', ...update.$set });
  });
  t.mock.method(Post, 'findById', async (id) =>
    fakeMongoDoc({ _id: id, author: 'Ann', title: 'Old', content: 'old', picture: overrides.oldPicture }),
  );
  t.mock.method(Post, 'findByIdAndDelete', async (id) => {
    if (overrides.deleteReturnsNull) return null;
    return fakeMongoDoc({ _id: id, author: 'Ann', title: 'T', content: 'C', picture: overrides.oldPicture });
  });
  return store;
}

// Writes a file into static/ as if it had been uploaded earlier, and removes it after the test.
function storedPicture(t, extension = '.png') {
  const name = `${randomUUID()}${extension}`;
  const file = path.join(STATIC_DIR, name);
  writeFileSync(file, 'old-bytes');
  t.after(() => existsSync(file) && unlinkSync(file));
  return { name, file };
}

function pictureForm(fields, { type = 'image/png', fileName = 'photo.png', bytes = 'fake-png-bytes' } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('picture', new Blob([Buffer.from(bytes)], { type }), fileName);
  return form;
}

// Every file in static/ except .gitkeep, to check that a rejected upload left nothing behind.
const staticFiles = () => readdirSync(STATIC_DIR).filter((f) => f !== '.gitkeep').sort();

describe('AC-1 create indexes chunks', () => {
  test('POST /api/posts with a 2000 character body stores 201 and at least 2 chunks', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const content = longContent.slice(0, 2000);
    mockPostMethods(t, { id });
    const res = await postJson(app.url, '/api/posts', 'POST', { author: 'Ann', title: 'Garden', content });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.title, 'Garden');
    const chunks = chunksFor(id);
    assert.ok(chunks.length >= 2, `got ${chunks.length} chunks`);
    for (const c of chunks) assert.equal(c.embedding.length, 384);
  });
});

describe('AC-2 update re-indexes the post', () => {
  test('changing the content replaces the old chunks with the new count', async (t) => {
    const id = new mongoose.Types.ObjectId();
    mockPostMethods(t, { id });
    const first = await postJson(app.url, '/api/posts', 'POST', { author: 'Ann', title: 'G', content: longContent });
    assert.equal(first.status, 201);
    const before = chunksFor(id).length;
    assert.ok(before >= 2);

    const shortContent = 'Short note about basil.';
    const res = await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), content: shortContent });
    assert.equal(res.status, 200);
    const after = chunksFor(id);
    assert.equal(after.length, 1, 'only the new content is indexed');
    assert.equal(after[0].text, shortContent);
    assert.ok(after.length < before);
  });
});

describe('AC-3 delete removes all chunks', () => {
  test('DELETE /api/posts/:id removes every chunk for that post and keeps others', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const otherId = new mongoose.Types.ObjectId();
    mockPostMethods(t, { id });
    await postJson(app.url, '/api/posts', 'POST', { author: 'Ann', title: 'G', content: longContent });
    t.mock.method(Post, 'create', async () => fakeMongoDoc({ _id: otherId, author: 'Bob', title: 'O', content: 'other post text' }));
    await postJson(app.url, '/api/posts', 'POST', { author: 'Bob', title: 'O', content: 'other post text' });
    assert.ok(chunksFor(id).length >= 2);
    assert.equal(chunksFor(otherId).length, 1);

    const res = await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.equal(chunksFor(id).length, 0);
    assert.equal(chunksFor(otherId).length, 1);
  });
});

describe('AC-4 indexer failure does not change the write response', () => {
  test('create still returns 201 with the saved post, and the error is logged', async (t) => {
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
    };
    app = await startApp({ indexer: failing });
    const errors = t.mock.method(console, 'error', () => {});
    mockPostMethods(t);

    const res = await postJson(app.url, '/api/posts', 'POST', { author: 'Ann', title: 'Safe', content: 'Body text.' });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.title, 'Safe');
    assert.ok(
      errors.mock.calls.some((c) => String(c.arguments[0]).includes('[ai-index] index failed')),
      'index failure is logged',
    );
  });

  test('update and delete also succeed when the indexer fails', async (t) => {
    await app.close();
    const failing = {
      indexPost: async () => {
        throw new Error('x');
      },
      reindexPost: async () => {
        throw new Error('x');
      },
      removePost: async () => {
        throw new Error('x');
      },
    };
    app = await startApp({ indexer: failing });
    t.mock.method(console, 'error', () => {});
    mockPostMethods(t);
    const id = new mongoose.Types.ObjectId();
    const put = await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), title: 'New' });
    assert.equal(put.status, 200);
    const del = await fetch(`${app.url}/api/posts/${id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
  });
});

describe('AC-5 reindex is idempotent', () => {
  test('running reindexAll twice leaves the same chunk count', async () => {
    const indexer = createIndexer({ vectorStore, embeddings: new FakeEmbeddings(), chunkSize: 800, chunkOverlap: 100 });
    const posts = [
      { _id: new mongoose.Types.ObjectId(), author: 'Ann', title: 'A', content: longContent },
      { _id: new mongoose.Types.ObjectId(), author: 'Bob', title: 'B', content: 'Short post.' },
    ];
    const first = await indexer.reindexAll(posts);
    const countAfterFirst = vectorStore.records.length;
    const second = await indexer.reindexAll(posts);
    assert.equal(vectorStore.records.length, countAfterFirst);
    assert.deepEqual(first, second);
    assert.equal(second.posts, 2);
  });
});

describe('AC-22 PUT /api/posts with multipart picture', () => {
  test('a picture file is stored in static/ and recorded on the post', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id });
    const form = new FormData();
    form.append('_id', String(id));
    form.append('title', 'With picture');
    form.append('picture', new Blob([Buffer.from('fake-png-bytes')], { type: 'image/png' }), 'photo.png');

    const res = await fetch(`${app.url}/api/posts`, { method: 'PUT', body: form });
    assert.equal(res.status, 200);
    const body = await res.json();
    t.after(() => {
      if (body.picture && existsSync(path.join(STATIC_DIR, body.picture))) {
        unlinkSync(path.join(STATIC_DIR, body.picture));
      }
    });
    assert.match(store.changes.picture, /\.png$/);
    assert.equal(body.picture, store.changes.picture);
    assert.ok(existsSync(path.join(STATIC_DIR, body.picture)), 'file exists in static/');
    assert.equal(readFileSync(path.join(STATIC_DIR, body.picture), 'utf8'), 'fake-png-bytes', 'the uploaded bytes are stored');
    assert.equal(store.changes.title, 'With picture');
  });

  test('a multipart PUT without a file leaves picture unchanged', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id });
    const form = new FormData();
    form.append('_id', String(id));
    form.append('title', 'No file');
    const res = await fetch(`${app.url}/api/posts`, { method: 'PUT', body: form });
    assert.equal(res.status, 200);
    assert.equal('picture' in store.changes, false, 'picture key is not sent to the database');
  });

  test('a JSON PUT still works and leaves picture unchanged', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id });
    const res = await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), content: 'json edit' });
    assert.equal(res.status, 200);
    assert.equal('picture' in store.changes, false);
    assert.equal((await res.json()).content, 'json edit');
  });

  test('PUT without _id returns 400', async () => {
    const res = await postJson(app.url, '/api/posts', 'PUT', { title: 'no id' });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).message);
  });
});

describe('AC-25 existing CRUD status codes and bodies', () => {
  test('GET /api/posts returns the list as JSON', async (t) => {
    t.mock.method(Post, 'find', () => fakeQuery([fakeMongoDoc({ _id: 'a', title: 'T', author: 'A', content: 'C' })]));
    t.mock.method(Post, 'countDocuments', async () => 1);
    const res = await fetch(`${app.url}/api/posts`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.items.length, 1);
    assert.equal(body.total, 1);
  });

  test('GET /api/posts/:id returns 404 when the post does not exist', async (t) => {
    t.mock.method(Post, 'findById', async () => null);
    const res = await fetch(`${app.url}/api/posts/${new mongoose.Types.ObjectId()}`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { message: 'Post not found' });
  });

  test('GET /api/posts/:id with a malformed id returns 400 from a CastError', async (t) => {
    const cast = Object.assign(new Error('Cast to ObjectId failed'), { name: 'CastError' });
    t.mock.method(Post, 'findById', async () => {
      throw cast;
    });
    const res = await fetch(`${app.url}/api/posts/not-an-id`);
    assert.equal(res.status, 400);
  });

  test('POST /api/posts with a validation error returns 400', async (t) => {
    const validation = Object.assign(new Error('author is required'), { name: 'ValidationError' });
    t.mock.method(Post, 'create', async () => {
      throw validation;
    });
    const res = await postJson(app.url, '/api/posts', 'POST', { title: 'x' });
    assert.equal(res.status, 400);
  });

  test('PUT /api/posts for an unknown id returns 404', async (t) => {
    mockPostMethods(t, { updateReturnsNull: true });
    const res = await postJson(app.url, '/api/posts', 'PUT', { _id: String(new mongoose.Types.ObjectId()) });
    assert.equal(res.status, 404);
  });

  test('DELETE /api/posts/:id for an unknown id returns 404', async (t) => {
    mockPostMethods(t, { deleteReturnsNull: true });
    const res = await fetch(`${app.url}/api/posts/${new mongoose.Types.ObjectId()}`, { method: 'DELETE' });
    assert.equal(res.status, 404);
  });
});

describe('only author, title and content are writable', () => {
  test('PUT drops update operators, _id, picture and unknown fields from the body', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id });
    const res = await postJson(app.url, '/api/posts', 'PUT', {
      _id: String(id),
      title: 'Kept',
      $rename: { content: 'hidden' },
      $inc: { __v: 5 },
      $unset: { author: '' },
      picture: '../secret.txt',
      role: 'admin',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(store.update), ['$set'], 'only $set reaches the database');
    assert.deepEqual(store.changes, { title: 'Kept' });
  });

  test('POST stores only the post fields, not a client-chosen _id or picture', async (t) => {
    const store = mockPostMethods(t);
    const res = await postJson(app.url, '/api/posts', 'POST', {
      _id: '65a000000000000000000099',
      author: 'Ann',
      title: 'T',
      content: 'C',
      picture: 'someone-else.png',
      $where: 'sleep(1000)',
    });
    assert.equal(res.status, 201);
    assert.deepEqual(store.created, { author: 'Ann', title: 'T', content: 'C' });
  });

  test('a non-string field is dropped, so a required field missing fails validation as before', async (t) => {
    const store = mockPostMethods(t, { id: new mongoose.Types.ObjectId() });
    await postJson(app.url, '/api/posts', 'PUT', { _id: String(new mongoose.Types.ObjectId()), title: { $gt: '' } });
    assert.deepEqual(store.changes, {});
  });

  test('a non-string _id returns 400', async () => {
    const res = await postJson(app.url, '/api/posts', 'PUT', { _id: { $ne: null }, title: 'x' });
    assert.equal(res.status, 400);
  });
});

describe('picture uploads', () => {
  test('the stored extension comes from the image type, not the client file name', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id });
    const form = pictureForm({ _id: String(id) }, { type: 'image/jpeg', fileName: 'photo.html' });
    const res = await fetch(`${app.url}/api/posts`, { method: 'PUT', body: form });
    assert.equal(res.status, 200);
    const file = path.join(STATIC_DIR, store.changes.picture);
    t.after(() => existsSync(file) && unlinkSync(file));
    assert.match(store.changes.picture, /^[0-9a-f-]{36}\.jpg$/);
  });

  test('a non-image type (HTML, SVG) is rejected with 415 and nothing is stored', async (t) => {
    const before = staticFiles();
    for (const type of ['text/html', 'image/svg+xml']) {
      const store = mockPostMethods(t);
      const form = pictureForm({ author: 'Ann', title: 'T', content: 'C' }, { type, fileName: 'x.html' });
      const res = await fetch(`${app.url}/api/posts`, { method: 'POST', body: form });
      assert.equal(res.status, 415, type);
      assert.match((await res.json()).message, /PNG, JPEG/);
      assert.equal(store.created, null, 'no post is created');
    }
    assert.deepEqual(staticFiles(), before);
  });

  test('a file over the size limit is rejected with 413 and nothing is stored', async (t) => {
    const before = staticFiles();
    mockPostMethods(t);
    const big = 'x'.repeat(5 * 1024 * 1024 + 1);
    const form = pictureForm({ author: 'Ann', title: 'T', content: 'C' }, { bytes: big });
    const res = await fetch(`${app.url}/api/posts`, { method: 'POST', body: form });
    assert.equal(res.status, 413);
    assert.match((await res.json()).message, /larger than 5 MB/);
    assert.deepEqual(staticFiles(), before);
  });

  test('replacing the picture deletes the old file', async (t) => {
    const old = storedPicture(t);
    const id = new mongoose.Types.ObjectId();
    const store = mockPostMethods(t, { id, oldPicture: old.name });
    const res = await fetch(`${app.url}/api/posts`, { method: 'PUT', body: pictureForm({ _id: String(id) }) });
    assert.equal(res.status, 200);
    const fresh = path.join(STATIC_DIR, store.changes.picture);
    t.after(() => existsSync(fresh) && unlinkSync(fresh));
    assert.ok(existsSync(fresh), 'the new file is stored');
    assert.equal(existsSync(old.file), false, 'the old file is gone');
  });

  test('an upload for an unknown post returns 404 and leaves no file behind', async (t) => {
    const before = staticFiles();
    mockPostMethods(t, { updateReturnsNull: true });
    const form = pictureForm({ _id: String(new mongoose.Types.ObjectId()) });
    const res = await fetch(`${app.url}/api/posts`, { method: 'PUT', body: form });
    assert.equal(res.status, 404);
    assert.deepEqual(staticFiles(), before);
  });

  test('a create that fails validation removes the uploaded file', async (t) => {
    const before = staticFiles();
    const validation = Object.assign(new Error('author is required'), { name: 'ValidationError' });
    t.mock.method(Post, 'create', async () => {
      throw validation;
    });
    const res = await fetch(`${app.url}/api/posts`, { method: 'POST', body: pictureForm({ title: 'T' }) });
    assert.equal(res.status, 400);
    assert.deepEqual(staticFiles(), before);
  });

  test('deleting a post deletes its picture', async (t) => {
    const old = storedPicture(t);
    mockPostMethods(t, { oldPicture: old.name });
    const res = await fetch(`${app.url}/api/posts/${new mongoose.Types.ObjectId()}`, { method: 'DELETE' });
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
  test('an unexpected error returns 500 with a generic message, and the detail is only logged', async (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    t.mock.method(Post, 'find', () =>
      fakeQuery(() => {
        throw new Error('connection to db-internal-7:27017 refused');
      }),
    );
    const res = await fetch(`${app.url}/api/posts`);
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { message: 'Internal server error' });
    assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]?.message).includes('db-internal-7')));
  });

  test('malformed JSON returns 400 JSON', async () => {
    const res = await fetch(`${app.url}/api/posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"title":',
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { message: 'Invalid JSON body' });
  });

  test('an unknown /api route returns 404 JSON', async () => {
    const res = await fetch(`${app.url}/api/nope`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { message: 'Not found' });
  });
});

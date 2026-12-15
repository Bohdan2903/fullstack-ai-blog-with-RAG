import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import Post from '../Post.js';
import { createIndexer } from '../ai/indexer.js';
import { MemoryVectorStore } from '../ai/vectorStore.js';
import { FakeEmbeddings, baseEnv, startApp, fakeMongoDoc, postJson } from './fakes.js';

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
  t.mock.method(Post, 'findByIdAndUpdate', async (id, changes) => {
    store.changes = changes;
    if (overrides.updateReturnsNull) return null;
    return fakeMongoDoc({ _id: id, author: 'Ann', title: 'Old', content: 'old', ...changes });
  });
  t.mock.method(Post, 'findByIdAndDelete', async (id) => {
    if (overrides.deleteReturnsNull) return null;
    return fakeMongoDoc({ _id: id, author: 'Ann', title: 'T', content: 'C' });
  });
  return store;
}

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
    t.mock.method(Post, 'find', async () => [fakeMongoDoc({ _id: 'a', title: 'T', author: 'A', content: 'C' })]);
    const res = await fetch(`${app.url}/api/posts`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).length, 1);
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

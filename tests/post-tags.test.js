// Post tags: normalization and validation (tags.ts), writing them through the posts API, the
// ?tag= filter and the tag counts. Post model methods are stubbed, so no MongoDB is needed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Post from '../src/modules/posts/post.model.ts';
import { normalizeTag, parseTags } from '../src/modules/posts/tags.ts';
import { createIndexer } from '../src/modules/ai/rag/indexer.js';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.js';
import { FakeEmbeddings, baseEnv, startApp, fakeMongoDoc, fakeQuery, postJson } from './fakes.js';

describe('normalizeTag / parseTags', () => {
  test('trims, lower-cases, drops a leading # and turns spaces into dashes', () => {
    assert.equal(normalizeTag('  #Node JS '), 'node-js');
    assert.equal(normalizeTag('Выпечка'), 'выпечка');
  });

  test('accepts an array or a comma-separated string, drops empties and duplicates', () => {
    assert.deepEqual(parseTags(['RAG', 'rag', ' ', '#ai']), ['rag', 'ai']);
    assert.deepEqual(parseTags('rag, AI ,, cooking'), ['rag', 'ai', 'cooking']);
    assert.deepEqual(parseTags(''), []);
    assert.deepEqual(parseTags([]), []);
  });

  test('rejects more than 5 tags, bad characters, long tags and non-strings with 400', () => {
    const rejects = (value, pattern) =>
      assert.throws(() => parseTags(value), (err) => err.status === 400 && pattern.test(err.message));
    rejects('a,b,c,d,e,f', /at most 5/);
    rejects(['c++'], /Invalid tag "c\+\+"/);
    rejects(['a'.repeat(31)], /up to 30/);
    rejects([1], /list of strings/);
    rejects({ tag: 'x' }, /list of strings/);
  });
});

describe('tags over HTTP', () => {
  let restoreEnv;
  let app;

  beforeEach(async () => {
    restoreEnv = baseEnv();
    const indexer = createIndexer({ vectorStore: new MemoryVectorStore(), embeddings: new FakeEmbeddings(), chunkSize: 800, chunkOverlap: 100 });
    app = await startApp({ indexer });
  });

  afterEach(async () => {
    await app.close();
    restoreEnv();
  });

  test('POST stores normalized tags', async (t) => {
    let created;
    t.mock.method(Post, 'create', async (doc) => {
      created = doc;
      return fakeMongoDoc({ _id: new mongoose.Types.ObjectId(), ...doc });
    });
    const res = await postJson(app.url, '/api/posts', 'POST', {
      author: 'Ann', title: 'T', content: 'C', tags: ['RAG', '#Node JS'],
    });
    assert.equal(res.status, 201);
    assert.deepEqual(created.tags, ['rag', 'node-js']);
  });

  test('multipart forms send tags as a comma-separated string', async (t) => {
    let created;
    t.mock.method(Post, 'create', async (doc) => {
      created = doc;
      return fakeMongoDoc({ _id: new mongoose.Types.ObjectId(), ...doc });
    });
    const form = new FormData();
    for (const [k, v] of Object.entries({ author: 'Ann', title: 'T', content: 'C', tags: 'rag, cooking' })) form.append(k, v);
    const res = await fetch(`${app.url}/api/posts`, { method: 'POST', body: form });
    assert.equal(res.status, 201);
    assert.deepEqual(created.tags, ['rag', 'cooking']);
  });

  test('invalid tags return 400 and nothing is stored', async (t) => {
    const create = t.mock.method(Post, 'create', async () => assert.fail('must not be called'));
    const res = await postJson(app.url, '/api/posts', 'POST', {
      author: 'Ann', title: 'T', content: 'C', tags: ['a', 'b', 'c', 'd', 'e', 'f'],
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /at most 5/);
    assert.equal(create.mock.callCount(), 0);
  });

  test('PUT without tags keeps them; with [] clears them', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const updates = [];
    t.mock.method(Post, 'findById', async () => fakeMongoDoc({ _id: id, author: 'Ann', title: 'T', content: 'C', tags: ['rag'] }));
    t.mock.method(Post, 'findByIdAndUpdate', async (_id, update) => {
      updates.push(update.$set);
      return fakeMongoDoc({ _id: id, author: 'Ann', title: 'T', content: 'C', ...update.$set });
    });
    await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), title: 'New' });
    await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), tags: [] });
    assert.equal('tags' in updates[0], false);
    assert.deepEqual(updates[1].tags, []);
  });

  test('GET /api/posts?tag= filters by the normalized tag, newest first', async (t) => {
    let query;
    const find = t.mock.method(Post, 'find', () => (query = fakeQuery([])));
    const count = t.mock.method(Post, 'countDocuments', async () => 0);
    const res = await fetch(`${app.url}/api/posts?tag=%23RAG`);
    assert.equal(res.status, 200);
    assert.deepEqual(find.mock.calls[0].arguments[0], { tags: 'rag' });
    assert.deepEqual(count.mock.calls[0].arguments[0], { tags: 'rag' }, 'the total counts only tagged posts');
    assert.deepEqual(query.calls[0], ['sort', { _id: -1 }]);
  });

  test('GET /api/posts with ?tag repeated returns 400', async () => {
    const res = await fetch(`${app.url}/api/posts?tag=a&tag=b`);
    assert.equal(res.status, 400);
  });

  test('GET /api/posts/tags returns tag counts', async (t) => {
    t.mock.method(Post, 'aggregate', async () => [{ tag: 'rag', count: 3 }, { tag: 'ai', count: 1 }]);
    const res = await fetch(`${app.url}/api/posts/tags`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), [{ tag: 'rag', count: 3 }, { tag: 'ai', count: 1 }]);
  });
});

// Post tags (normalization, validation, writing through the API, the ?tag= filter, tag counts) and
// the paging of GET /api/posts. Post model methods are stubbed, so no MongoDB is needed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import mongoose from 'mongoose';
import Post from '../src/modules/posts/post.model.ts';
import { normalizeTag, parseTags } from '../src/modules/posts/tags.ts';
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
  tokenFor,
  ALICE,
} from './fakes.ts';
import type { FakeQuery, TestApp } from './fakes.ts';

let restoreEnv: () => void;
let app: TestApp;
let token: string;

beforeEach(async () => {
  restoreEnv = baseEnv();
  token = await tokenFor(ALICE);
  const indexer = createIndexer({ vectorStore: new MemoryVectorStore(), embeddings: new FakeEmbeddings(), chunkSize: 800, chunkOverlap: 100 });
  app = await startApp({ indexer });
});

afterEach(async () => {
  await app.close();
  restoreEnv();
});

interface ListBody {
  items: unknown[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

// Post.find/countDocuments for a list of `total` posts. Every find query is recorded.
function mockPosts(t: TestContext, total: number): FakeQuery<unknown>[] {
  const queries: FakeQuery<unknown>[] = [];
  mockModel(t, Post, 'find', () => {
    const query = fakeQuery([fakeMongoDoc({ _id: 'a', author: 'A', title: 'T', content: 'C', tags: [] })]);
    queries.push(query);
    return query;
  });
  mockModel(t, Post, 'countDocuments', async () => total);
  return queries;
}

describe('tags: normalization and validation', () => {
  test('normalizeTag and parseTags trim, lower-case, drop #, dedupe and drop empties', () => {
    assert.equal(normalizeTag('  #Node JS '), 'node-js');
    assert.equal(normalizeTag('Выпечка'), 'выпечка');
    assert.deepEqual(parseTags(['RAG', 'rag', ' ', '#ai']), ['rag', 'ai']);
    assert.deepEqual(parseTags('rag, AI ,, cooking'), ['rag', 'ai', 'cooking']);
    assert.deepEqual(parseTags(''), []);
  });

  test('more than 5 tags, bad characters, long tags and non-strings are rejected with 400', () => {
    const rejects = (value: unknown, pattern: RegExp) =>
      assert.throws(
        () => parseTags(value),
        (err: unknown) => err instanceof Error && 'status' in err && err.status === 400 && pattern.test(err.message),
      );
    rejects('a,b,c,d,e,f', /at most 5/);
    rejects(['c++'], /Invalid tag "c\+\+"/);
    rejects(['a'.repeat(31)], /up to 30/);
    rejects([1], /list of strings/);
    rejects({ tag: 'x' }, /list of strings/);
  });
});

describe('tags over HTTP', () => {
  test('POST stores normalized tags from JSON or a comma string (multipart); invalid tags store nothing', async (t) => {
    let created: Record<string, unknown> = {};
    mockModel(t, Post, 'create', async (doc: Record<string, unknown>) => {
      created = doc;
      return fakeMongoDoc({ _id: new mongoose.Types.ObjectId(), ...doc });
    });
    const json = await postJson(app.url, '/api/posts', 'POST', { title: 'T', content: 'C', tags: ['RAG', '#Node JS'] }, token);
    assert.equal(json.status, 201);
    assert.deepEqual(created.tags, ['rag', 'node-js']);

    const form = new FormData();
    for (const [k, v] of Object.entries({ title: 'T', content: 'C', tags: 'rag, cooking' })) form.append(k, v);
    const multipart = await fetch(`${app.url}/api/posts`, { method: 'POST', body: form, headers: { authorization: `Bearer ${token}` } });
    assert.equal(multipart.status, 201);
    assert.deepEqual(created.tags, ['rag', 'cooking']);

    const create = mockModel(t, Post, 'create', async () => assert.fail('must not be called'));
    const bad = await postJson(app.url, '/api/posts', 'POST', { title: 'T', content: 'C', tags: ['a', 'b', 'c', 'd', 'e', 'f'] }, token);
    assert.equal(bad.status, 400);
    assert.deepEqual((await readJson<{ errors: unknown[] }>(bad)).errors, [{ field: 'tags', message: 'A post can have at most 5 tags' }]);
    assert.equal(create.mock.callCount(), 0);
  });

  test('PUT without tags keeps them; PUT with [] clears them', async (t) => {
    const id = new mongoose.Types.ObjectId();
    const updates: Record<string, unknown>[] = [];
    mockModel(t, Post, 'findById', async () => fakeMongoDoc({ _id: id, author: 'Alice', authorId: ALICE.id, title: 'T', content: 'C', tags: ['rag'] }));
    mockModel(t, Post, 'findByIdAndUpdate', async (_id: unknown, update: { $set: Record<string, unknown> }) => {
      updates.push(update.$set);
      return fakeMongoDoc({ _id: id, author: 'Ann', title: 'T', content: 'C', ...update.$set });
    });
    await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), title: 'New' }, token);
    await postJson(app.url, '/api/posts', 'PUT', { _id: String(id), tags: [] }, token);
    assert.equal('tags' in (updates[0] ?? {}), false);
    assert.deepEqual(updates[1]?.tags, []);
  });

  test('GET /api/posts?tag= filters items and total by the normalized tag, newest first', async (t) => {
    const query = fakeQuery<unknown[]>([]);
    const find = mockModel(t, Post, 'find', () => query);
    const count = mockModel(t, Post, 'countDocuments', async () => 0);
    const res = await fetch(`${app.url}/api/posts?tag=%23RAG`);
    assert.equal(res.status, 200);
    assert.deepEqual(find.mock.calls[0]?.arguments[0], { tags: 'rag' });
    assert.deepEqual(count.mock.calls[0]?.arguments[0], { tags: 'rag' }, 'the total counts only tagged posts');
    assert.deepEqual(query.calls[0], ['sort', { _id: -1 }]);
  });

  test('GET /api/posts/tags returns the tag counts', async (t) => {
    mockModel(t, Post, 'aggregate', async () => [{ tag: 'rag', count: 3 }, { tag: 'ai', count: 1 }]);
    const res = await fetch(`${app.url}/api/posts/tags`);
    assert.equal(res.status, 200);
    assert.deepEqual(await readJson(res), [{ tag: 'rag', count: 3 }, { tag: 'ai', count: 1 }]);
  });
});

describe('GET /api/posts pagination', () => {
  test('defaults are page 1, 10 per page, newest first, with the page envelope', async (t) => {
    const queries = mockPosts(t, 23);
    const res = await fetch(`${app.url}/api/posts`);
    assert.equal(res.status, 200);
    const body = await readJson<ListBody>(res);
    assert.deepEqual({ ...body, items: body.items.length }, { items: 1, total: 23, page: 1, limit: 10, pages: 3 });
    assert.deepEqual(queries[0]?.calls, [['sort', { _id: -1 }], ['skip', 0], ['limit', 10]]);
  });

  test('?page=3&limit=5 skips the first 10 posts', async (t) => {
    const queries = mockPosts(t, 23);
    const body = await readJson<ListBody>(await fetch(`${app.url}/api/posts?page=3&limit=5`));
    assert.deepEqual([body.page, body.limit, body.pages], [3, 5, 5]);
    assert.deepEqual(queries[0]?.calls, [['sort', { _id: -1 }], ['skip', 10], ['limit', 5]]);
  });

  test('a page past the end is empty, not an error', async (t) => {
    mockModel(t, Post, 'find', () => fakeQuery([]));
    mockModel(t, Post, 'countDocuments', async () => 3);
    const res = await fetch(`${app.url}/api/posts?page=9`);
    assert.equal(res.status, 200);
    assert.deepEqual(await readJson(res), { items: [], total: 3, page: 9, limit: 10, pages: 1 });
  });

  test('invalid page, limit or repeated tag values return 400 without querying', async (t) => {
    for (const qs of ['page=0', 'page=-1', 'page=1.5', 'page=abc', 'limit=0', 'limit=51', 'page=1&page=2', 'tag=a&tag=b']) {
      const find = mockModel(t, Post, 'find', () => fakeQuery([]));
      const res = await fetch(`${app.url}/api/posts?${qs}`);
      assert.equal(res.status, 400, qs);
      assert.equal(typeof (await readJson<{ message: unknown }>(res)).message, 'string', qs);
      assert.equal(find.mock.callCount(), 0, qs);
      t.mock.restoreAll();
    }
  });
});

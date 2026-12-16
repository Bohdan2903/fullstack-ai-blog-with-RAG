// GET /api/posts pages: ?page and ?limit, the response envelope and validation. Post model
// methods are stubbed, so no MongoDB is needed.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Post from '../src/modules/posts/post.model.ts';
import { baseEnv, startApp, fakeMongoDoc, fakeQuery } from './fakes.js';

let restoreEnv;
let app;

beforeEach(async () => {
  restoreEnv = baseEnv();
  app = await startApp();
});

afterEach(async () => {
  await app.close();
  restoreEnv();
});

function mockPosts(t, total) {
  const queries = [];
  t.mock.method(Post, 'find', () => {
    const query = fakeQuery([fakeMongoDoc({ _id: 'a', author: 'A', title: 'T', content: 'C', tags: [] })]);
    queries.push(query);
    return query;
  });
  t.mock.method(Post, 'countDocuments', async () => total);
  return queries;
}

describe('GET /api/posts pagination', () => {
  test('defaults: page 1, 10 per page, newest first', async (t) => {
    const queries = mockPosts(t, 23);
    const res = await fetch(`${app.url}/api/posts`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual({ ...body, items: body.items.length }, { items: 1, total: 23, page: 1, limit: 10, pages: 3 });
    assert.deepEqual(queries[0].calls, [['sort', { _id: -1 }], ['skip', 0], ['limit', 10]]);
  });

  test('?page=3&limit=5 skips the first 10', async (t) => {
    const queries = mockPosts(t, 23);
    const body = await (await fetch(`${app.url}/api/posts?page=3&limit=5`)).json();
    assert.deepEqual([body.page, body.limit, body.pages], [3, 5, 5]);
    assert.deepEqual(queries[0].calls, [['sort', { _id: -1 }], ['skip', 10], ['limit', 5]]);
  });

  test('a page past the end is empty, not an error', async (t) => {
    t.mock.method(Post, 'find', () => fakeQuery([]));
    t.mock.method(Post, 'countDocuments', async () => 3);
    const res = await fetch(`${app.url}/api/posts?page=9`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { items: [], total: 3, page: 9, limit: 10, pages: 1 });
  });

  test('no posts: pages is 0', async (t) => {
    t.mock.method(Post, 'find', () => fakeQuery([]));
    t.mock.method(Post, 'countDocuments', async () => 0);
    const body = await (await fetch(`${app.url}/api/posts`)).json();
    assert.deepEqual([body.total, body.pages], [0, 0]);
  });

  for (const qs of ['page=0', 'page=-1', 'page=1.5', 'page=abc', 'limit=0', 'limit=51', 'page=1&page=2']) {
    test(`?${qs} returns 400`, async (t) => {
      const find = t.mock.method(Post, 'find', () => fakeQuery([]));
      const res = await fetch(`${app.url}/api/posts?${qs}`);
      assert.equal(res.status, 400);
      assert.match((await res.json()).message, /(page|limit) must be a whole number/);
      assert.equal(find.mock.callCount(), 0);
    });
  }
});

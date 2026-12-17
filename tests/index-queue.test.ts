// The durable RAG index queue (src/modules/posts/indexQueue.ts): the job is stored before the
// write is answered, a failed job is retried and then given up on, a job that runs twice leaves
// the same index behind, and jobs left by a process that died are picked up at start-up.
// Everything runs against the in-memory job store and an in-memory vector store: no MongoDB.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import type { TestContext } from 'node:test';
import Post from '../src/modules/posts/post.model.ts';
import {
  drainIndexing,
  enqueuePostIndexing,
  pendingIndexing,
  setIndexJobStore,
  startIndexWorker,
  stopIndexWorker,
} from '../src/modules/posts/indexQueue.ts';
import { MemoryIndexJobStore, toJobPost } from '../src/modules/posts/indexJobStore.ts';
import { createIndexer } from '../src/modules/ai/rag/indexer.ts';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.ts';
import { FakeEmbeddings, baseEnv, fakeMongoDoc, mockModel, postJson, startApp, tokenFor, ALICE } from './fakes.ts';
import type { TestApp } from './fakes.ts';
import type { Indexer } from '../src/modules/ai/types.ts';

let restoreEnv: () => void;
let app: TestApp;
let jobs: MemoryIndexJobStore;
let vectorStore: MemoryVectorStore;
let token: string;

// A real indexer over an in-memory vector store, so "the same index" means a real chunk count.
function realIndexer(): Indexer {
  vectorStore = new MemoryVectorStore();
  return createIndexer({ vectorStore, embeddings: new FakeEmbeddings(), chunkSize: 800, chunkOverlap: 100 });
}

// Wraps an indexer so its first `failures` upserts throw, as a flaky embedder would.
function flakyIndexer(inner: Indexer, failures: number): Indexer & { attempts: number } {
  const wrapper = {
    attempts: 0,
    indexPost: inner.indexPost,
    removePost: inner.removePost,
    reindexAll: inner.reindexAll,
    async reindexPost(post: Parameters<Indexer['reindexPost']>[0]) {
      wrapper.attempts += 1;
      if (wrapper.attempts <= failures) throw new Error(`embedder unavailable (attempt ${wrapper.attempts})`);
      return inner.reindexPost(post);
    },
  };
  return wrapper;
}

// Stubs the Post statics a create goes through, and returns the id the post is stored under.
function mockCreate(t: TestContext, id: mongoose.Types.ObjectId) {
  mockModel(t, Post, 'create', async (doc: Record<string, unknown>) => fakeMongoDoc({ _id: id, ...doc }));
}

const chunksFor = (postId: unknown) => vectorStore.records.filter((r) => r.postId === String(postId));

beforeEach(async () => {
  restoreEnv = baseEnv();
  token = await tokenFor(ALICE);
  app = await startApp({ indexer: realIndexer() });
  // Installed after startApp, which resets the queue's own default store.
  jobs = new MemoryIndexJobStore();
  setIndexJobStore(jobs);
});

afterEach(async () => {
  await app.close();
  stopIndexWorker();
  setIndexJobStore(undefined);
  restoreEnv();
});

describe('the job outlives the request', () => {
  test('a created post has its index job stored before the write is answered', async (t) => {
    await app.close();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const blocked: Indexer = {
      indexPost: async () => 0,
      reindexPost: async () => {
        await gate;
        return 1;
      },
      removePost: async () => {},
      reindexAll: async () => ({ posts: 0, chunks: 0 }),
    };
    app = await startApp({ indexer: blocked });
    setIndexJobStore(jobs);
    const id = new mongoose.Types.ObjectId();
    mockCreate(t, id);
    try {
      const created = await postJson(app.url, '/api/posts', 'POST', { title: 'Durable', content: 'Body.' }, token);
      assert.equal(created.status, 201);
      // The indexing has not finished - but the job is already in the queue, so a crash right
      // here leaves work to pick up instead of a post that is missing from the index.
      assert.equal(await pendingIndexing(), 1, 'the job is stored by the time the client is answered');
    } finally {
      release();
    }
    await drainIndexing();
    assert.equal(await pendingIndexing(), 0);
  });

  test('a queue that is unreachable is logged and the post is still created', async (t) => {
    const errors = t.mock.method(console, 'error', (..._args: unknown[]) => {});
    setIndexJobStore({
      enqueue: async () => {
        throw new Error('MongoDB is not connected');
      },
      claim: (now, staleBefore) => jobs.claim(now, staleBefore),
      finish: (postId) => jobs.finish(postId),
      retryLater: (postId, runAfter, error) => jobs.retryLater(postId, runAfter, error),
      giveUp: (postId, error) => jobs.giveUp(postId, error),
      size: () => jobs.size(),
      releaseRunning: () => jobs.releaseRunning(),
    });
    mockCreate(t, new mongoose.Types.ObjectId());
    const created = await postJson(app.url, '/api/posts', 'POST', { title: 'Still saved', content: 'Body.' }, token);
    assert.equal(created.status, 201, 'a broken queue never fails the write');
    assert.ok(
      errors.mock.calls.some((c) => String(c.arguments[0]).includes('[ai-index] could not queue upsert')),
      'the lost job is logged',
    );
  });
});

describe('retries', () => {
  test('a job that fails twice is retried until it indexes the post', async () => {
    const indexer = flakyIndexer(realIndexer(), 2);
    await app.close();
    app = await startApp({ indexer });
    setIndexJobStore(jobs);
    const id = new mongoose.Types.ObjectId();
    await enqueuePostIndexing({ _id: id, title: 'Garden', author: 'Alice', authorId: ALICE.id, content: 'Tomatoes and basil.' });
    await drainIndexing();
    assert.equal(indexer.attempts, 3, 'two failures, then a run that worked');
    assert.equal(chunksFor(id).length, 1, 'the post is indexed after the retry');
    assert.equal(await pendingIndexing(), 0, 'nothing is left in the queue');
  });

  test('a job that keeps failing is given up on, out of the queue and logged', async (t) => {
    const errors = t.mock.method(console, 'error', (..._args: unknown[]) => {});
    const indexer = flakyIndexer(realIndexer(), Number.MAX_SAFE_INTEGER);
    await app.close();
    app = await startApp({ indexer });
    setIndexJobStore(jobs);
    await enqueuePostIndexing({ _id: new mongoose.Types.ObjectId(), title: 'Doomed', author: 'Alice', content: 'Body.' });
    await drainIndexing();
    assert.equal(indexer.attempts, 5, 'five attempts, then the queue stops retrying');
    assert.equal(await pendingIndexing(), 0, 'a job that gave up no longer blocks the queue');
    assert.ok(
      errors.mock.calls.some((c) => String(c.arguments[0]).includes('giving up')),
      'giving up names npm run ai:reindex as the way out',
    );
    assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes('ai:reindex')));
  });
});

describe('running a job again is safe', () => {
  test('the same upsert twice leaves one set of chunks, not two', async () => {
    const post = {
      _id: new mongoose.Types.ObjectId(),
      title: 'Garden',
      author: 'Alice',
      authorId: ALICE.id,
      content: 'Tomatoes, basil and beans grow here in early summer.',
    };
    await enqueuePostIndexing(post);
    await drainIndexing();
    const afterFirstRun = chunksFor(post._id).map((c) => c.text);
    assert.ok(afterFirstRun.length >= 1);

    // What a crash between "chunks written" and "job marked done" leads to: the same job again.
    await enqueuePostIndexing(post);
    await drainIndexing();
    assert.deepEqual(chunksFor(post._id).map((c) => c.text), afterFirstRun, 'the second run replaces, it does not add');
  });

  test('an edit while the job runs is indexed afterwards, and only the newer content is kept', async () => {
    const id = new mongoose.Types.ObjectId();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inner = realIndexer();
    let firstRun = true;
    const slow: Indexer = {
      ...inner,
      async reindexPost(post) {
        if (firstRun) {
          firstRun = false;
          await gate;
        }
        return inner.reindexPost(post);
      },
    };
    await app.close();
    app = await startApp({ indexer: slow });
    setIndexJobStore(jobs);

    const base = { _id: id, title: 'Garden', author: 'Alice', authorId: ALICE.id };
    const firstJob = enqueuePostIndexing({ ...base, content: 'First version.' });
    await firstJob;
    await enqueuePostIndexing({ ...base, content: 'Second version.' });
    release();
    await drainIndexing();
    assert.deepEqual(chunksFor(id).map((c) => c.text), ['Second version.'], 'the edit during the run wins');
  });
});

describe('jobs left by a process that died', () => {
  test('a job still marked running at start-up goes back into the queue and runs', async () => {
    const store = new MemoryIndexJobStore();
    const id = new mongoose.Types.ObjectId();
    // The state a crash leaves behind: claimed, never finished.
    await store.enqueue({ postId: String(id), action: 'upsert', post: toJobPost({ _id: id, title: 'Lost', author: 'Alice', authorId: ALICE.id, content: 'Body of the lost post.' }) });
    const claimed = await store.claim(new Date(), new Date(0));
    assert.ok(claimed, 'the job was claimed before the crash');
    assert.equal(await store.size(), 1);

    setIndexJobStore(store);
    await startIndexWorker();
    await drainIndexing();
    assert.equal(chunksFor(id).length, 1, 'the unfinished job was picked up and run');
    assert.equal(await store.size(), 0);
  });
});

describe('the job store', () => {
  test('one job per post: a second change replaces the first instead of queueing another', async () => {
    const store = new MemoryIndexJobStore();
    await store.enqueue({ postId: 'p1', action: 'upsert', post: toJobPost({ _id: 'p1', content: 'one' }) });
    await store.enqueue({ postId: 'p1', action: 'remove' });
    assert.equal(await store.size(), 1);
    const job = await store.claim(new Date(), new Date(0));
    assert.equal(job?.action, 'remove', 'the newest state is what runs');
    assert.equal(job?.attempts, 1);
  });

  test('a change during a run keeps the claim and makes the worker run the job again', async () => {
    const store = new MemoryIndexJobStore();
    await store.enqueue({ postId: 'p1', action: 'upsert', post: toJobPost({ _id: 'p1', content: 'one' }) });
    await store.claim(new Date(), new Date(0));
    await store.enqueue({ postId: 'p1', action: 'remove' });
    // The claim still stands, so no second worker can take the job in the meantime.
    assert.equal(await store.claim(new Date(), new Date(0)), null);
    assert.equal(await store.finish('p1'), false, 'finish reports that the job must run again');
    const again = await store.claim(new Date(), new Date(0));
    assert.equal(again?.action, 'remove');
    assert.equal(await store.finish('p1'), true);
    assert.equal(await store.size(), 0);
  });

  test('toJobPost keeps what the indexer reads and leaves a legacy post without an owner', () => {
    const id = new mongoose.Types.ObjectId();
    assert.deepEqual(toJobPost({ _id: id, title: 'T', author: 'Alice', authorId: ALICE.id, content: 'C' }), {
      _id: String(id),
      title: 'T',
      author: 'Alice',
      authorId: ALICE.id,
      content: 'C',
    });
    assert.equal(toJobPost({ _id: id }).authorId, null, 'a post without an owner carries no author id');
  });
});

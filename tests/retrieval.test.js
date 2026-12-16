import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRetriever } from '../src/modules/ai/rag/retriever.js';
import { createIndexer } from '../src/modules/ai/rag/indexer.js';
import { chunkPost, embeddingInput } from '../src/modules/ai/rag/chunking.js';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.js';
import { FakeEmbeddings, baseEnv } from './fakes.js';

const POSTS = [
  { _id: 'cats', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day. Cats purr and hunt mice.' },
  { _id: 'dogs', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks. Dogs love fetch and swimming.' },
  { _id: 'rust', author: 'Ann', title: 'Rust', content: 'Rust gives memory safety. Rust has no garbage collector.' },
  { _id: 'bread', author: 'Cy', title: 'Bread', content: 'Bread needs flour, water and a long slow rise.' },
  { _id: 'tea', author: 'Bob', title: 'Tea', content: 'Green tea is brewed at a lower temperature than black tea.' },
];

async function indexed(posts) {
  const embeddings = new FakeEmbeddings();
  const vectorStore = new MemoryVectorStore();
  const indexer = createIndexer({ vectorStore, embeddings, chunkSize: 800, chunkOverlap: 100 });
  for (const p of posts) await indexer.indexPost(p);
  return { embeddings, vectorStore, indexer };
}

let restoreEnv;
beforeEach(() => {
  restoreEnv = baseEnv();
});
afterEach(() => restoreEnv());

describe('AC-7 retrieval returns at most k posts, each once, best first', () => {
  test('k limits the number of source posts and each post appears once', async () => {
    const { embeddings, vectorStore } = await indexed(POSTS);
    const retriever = createRetriever({ vectorStore, embeddings });
    const hits = await retriever.search('cats and their sleep and mice', { k: 2 });

    assert.ok(hits.length <= 2, `expected at most 2 posts, got ${hits.length}`);
    const ids = hits.map((h) => h.postId);
    assert.equal(new Set(ids).size, ids.length, 'each post appears once');
    assert.equal(hits[0].postId, 'cats', 'the best matching post comes first');
  });

  test('scores are in descending order', async () => {
    const { embeddings, vectorStore } = await indexed(POSTS);
    const hits = await createRetriever({ vectorStore, embeddings }).search('rust memory safety', { k: 4 });
    for (let i = 1; i < hits.length; i++) assert.ok(hits[i - 1].score >= hits[i].score);
    assert.equal(hits[0].postId, 'rust');
  });

  test('a post with many matching chunks still appears once', async () => {
    const long = {
      _id: 'long',
      author: 'Ann',
      title: 'Cats again',
      content: Array.from({ length: 30 }, (_, i) => `Cats sentence number ${i} about cats and mice.`).join(' '),
    };
    const { embeddings, vectorStore } = await indexed([...POSTS, long]);
    const stored = vectorStore.records.filter((r) => r.postId === 'long').length;
    assert.ok(stored >= 2, 'the long post produced several chunks');
    const hits = await createRetriever({ vectorStore, embeddings }).search('cats', { k: 4 });
    assert.equal(hits.filter((h) => h.postId === 'long').length, 1);
  });

  test('default k comes from RAG_TOP_K (4)', async () => {
    const { embeddings, vectorStore } = await indexed(POSTS);
    const hits = await createRetriever({ vectorStore, embeddings }).search('blog');
    assert.ok(hits.length <= 4);
    assert.equal(hits.length, 4);
  });
});

describe('FR-10 author pre-filter', () => {
  test('only posts by that author are returned', async () => {
    const { embeddings, vectorStore } = await indexed(POSTS);
    const hits = await createRetriever({ vectorStore, embeddings }).search('tea dogs rust cats', {
      k: 4,
      author: 'Ann',
    });
    assert.ok(hits.length > 0);
    assert.ok(hits.every((h) => h.author === 'Ann'), JSON.stringify(hits.map((h) => h.author)));
  });
});

describe('FR-1 chunking', () => {
  test('a 2000 character post gives at least 2 chunks, each with a 384 length embedding (AC-1)', async () => {
    const sentence = 'Blog writing is a craft that rewards patience and careful revision. ';
    const content = sentence.repeat(Math.ceil(2000 / sentence.length)).slice(0, 2000);
    const post = { _id: 'long-post', author: 'Ann', title: 'Craft', content };
    const chunks = await chunkPost(post, { chunkSize: 800, chunkOverlap: 100 });
    assert.ok(chunks.length >= 2, `got ${chunks.length} chunks`);
    for (const c of chunks) {
      assert.equal(c.postId, 'long-post');
      assert.equal(c.title, 'Craft');
      assert.equal(c.author, 'Ann');
      assert.ok(c.text.length <= 800);
    }
    assert.deepEqual(
      chunks.map((c) => c.chunkIndex),
      chunks.map((_, i) => i),
    );
    const [vec] = await new FakeEmbeddings().embedDocuments([embeddingInput(chunks[0])]);
    assert.equal(vec.length, 384);
  });

  test('the title is part of the embedded text but not of the stored text', async () => {
    const [chunk] = await chunkPost({ _id: 'x', author: 'A', title: 'Unique Title', content: 'body' });
    assert.equal(chunk.text, 'body');
    assert.match(embeddingInput(chunk), /^Unique Title\nbody$/);
  });
});

import { chunkPost, embeddingInput } from './chunking.js';
import { getConfig } from './config.js';

// Indexing used by the services (on write) and by scripts (reindex).
// Callers catch and log errors: a failed index must not fail the post write (FR-6).
export function createIndexer({ vectorStore, embeddings, chunkSize, chunkOverlap } = {}) {
  const cfg = getConfig();
  const size = chunkSize ?? cfg.chunkSize;
  const overlap = chunkOverlap ?? cfg.chunkOverlap;

  async function indexPost(post) {
    const chunks = await chunkPost(post, { chunkSize: size, chunkOverlap: overlap });
    if (chunks.length === 0) return 0;
    const vectors = await embeddings.embedDocuments(chunks.map(embeddingInput));
    await vectorStore.addChunks(chunks.map((c, i) => ({ ...c, embedding: vectors[i] })));
    return chunks.length;
  }

  async function removePost(postId) {
    await vectorStore.deleteByPostId(String(postId));
  }

  // Delete-then-insert keeps the chunk count in sync with the new content (AC-2).
  async function reindexPost(post) {
    await removePost(post._id);
    return indexPost(post);
  }

  // Full rebuild for ai:reindex. Idempotent: deletes everything, then indexes each post once.
  async function reindexAll(posts) {
    await vectorStore.deleteAll();
    let chunks = 0;
    for (const post of posts) chunks += await indexPost(post);
    return { posts: posts.length, chunks };
  }

  return { indexPost, removePost, reindexPost, reindexAll };
}

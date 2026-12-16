import { chunkPost, embeddingInput } from './chunking.ts';
import { getConfig } from '../config.ts';
import type { ChunkRecord, EmbeddingsLike, Indexer, PostLike, VectorStore } from '../types.ts';

export interface IndexerOptions {
  vectorStore: VectorStore;
  embeddings: EmbeddingsLike;
  chunkSize?: number;
  chunkOverlap?: number;
}

// Indexing used by the services (on write) and by scripts (reindex).
// Callers catch and log errors: a failed index must not fail the post write (FR-6).
export function createIndexer({ vectorStore, embeddings, chunkSize, chunkOverlap }: IndexerOptions): Indexer {
  const cfg = getConfig();
  const size = chunkSize ?? cfg.chunkSize;
  const overlap = chunkOverlap ?? cfg.chunkOverlap;

  // Chunks and embeds a post without writing anything: the slow, failure-prone part.
  async function prepare(post: PostLike): Promise<ChunkRecord[]> {
    const chunks = await chunkPost(post, { chunkSize: size, chunkOverlap: overlap });
    if (chunks.length === 0) return [];
    const vectors = await embeddings.embedDocuments(chunks.map(embeddingInput));
    return chunks.map((c, i) => ({ ...c, embedding: vectors[i] ?? [] }));
  }

  async function indexPost(post: PostLike) {
    const records = await prepare(post);
    if (records.length > 0) await vectorStore.addChunks(records);
    return records.length;
  }

  async function removePost(postId: unknown) {
    await vectorStore.deleteByPostId(String(postId));
  }

  // Delete-then-insert keeps the chunk count in sync with the new content (AC-2). The new chunks are
  // embedded first, so a failed embedding leaves the old chunks searchable instead of none.
  async function reindexPost(post: PostLike) {
    const records = await prepare(post);
    await removePost(post._id);
    if (records.length > 0) await vectorStore.addChunks(records);
    return records.length;
  }

  // Full rebuild for ai:reindex. Idempotent: deletes everything, then indexes each post once.
  async function reindexAll(posts: PostLike[]) {
    await vectorStore.deleteAll();
    let chunks = 0;
    for (const post of posts) chunks += await indexPost(post);
    return { posts: posts.length, chunks };
  }

  return { indexPost, removePost, reindexPost, reindexAll };
}

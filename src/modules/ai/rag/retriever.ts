import { getConfig } from '../config.ts';
import type { EmbeddingsLike, Retriever, SearchHit, VectorSearchOptions, VectorStore } from '../types.ts';

// Chunk-level vector search grouped to source posts: each post appears once, best chunk wins (FR-9).
export function createRetriever({ vectorStore, embeddings }: { vectorStore: VectorStore; embeddings: EmbeddingsLike }): Retriever {
  async function search(query: string, { k, authorId }: VectorSearchOptions = {}): Promise<SearchHit[]> {
    const limit = k ?? getConfig().topK;
    const vector = await embeddings.embedQuery(query);
    // Fetch more chunks than posts so that grouping still yields up to `limit` posts.
    const chunks = await vectorStore.search(vector, { k: limit * 4, authorId });
    const seen = new Map<string, SearchHit>();
    for (const c of chunks) {
      const postId = String(c.postId);
      if (seen.has(postId)) continue;
      seen.set(postId, {
        postId,
        title: c.title,
        author: c.author,
        // Chunks indexed before authorId existed have none until npm run ai:reindex.
        authorId: c.authorId ?? null,
        score: c.score,
        text: c.text,
        snippet: String(c.text ?? '').slice(0, 300),
      });
    }
    return [...seen.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  return { search };
}

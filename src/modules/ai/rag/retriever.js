import { getConfig } from '../config.js';

// Chunk-level vector search grouped to source posts: each post appears once, best chunk wins (FR-9).
export function createRetriever({ vectorStore, embeddings }) {
  async function search(query, { k, author } = {}) {
    const limit = k ?? getConfig().topK;
    const vector = await embeddings.embedQuery(query);
    // Fetch more chunks than posts so that grouping still yields up to `limit` posts.
    const chunks = await vectorStore.search(vector, { k: limit * 4, author });
    const seen = new Map();
    for (const c of chunks) {
      const postId = String(c.postId);
      if (seen.has(postId)) continue;
      seen.set(postId, {
        postId,
        title: c.title,
        author: c.author,
        score: c.score,
        text: c.text,
        snippet: String(c.text ?? '').slice(0, 300),
      });
    }
    return [...seen.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  return { search };
}

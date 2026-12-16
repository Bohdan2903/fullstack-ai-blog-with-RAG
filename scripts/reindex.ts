// npm run ai:reindex
// Deletes all chunks in post_chunks and re-indexes every post in `posts`. Idempotent (AC-5).
// Writes to the remote cluster: run it yourself, not from an agent.
import mongoose from 'mongoose';
import Post from '../src/modules/posts/post.model.ts';
import { getAiDeps } from '../src/modules/ai/container.ts';

async function main() {
  if (!process.env.DB_URL) throw new Error('DB_URL is not set (see .env.example).');
  await mongoose.connect(process.env.DB_URL);
  try {
    const posts = await Post.find().lean();
    const indexer = getAiDeps().indexer;
    const result = await indexer.reindexAll(
      posts.map((p) => ({ _id: String(p._id), title: p.title, author: p.author, authorId: p.authorId, content: p.content })),
    );
    console.log(`Re-indexed ${result.posts} posts into ${result.chunks} chunks.`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('ai:reindex failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

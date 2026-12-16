// npm run posts:backfill-dates
// Posts from before createdAt/updatedAt existed (post.model.ts timestamps) get both from the
// creation time inside their ObjectId. Only posts without createdAt are touched, so running it
// again changes nothing. Writes to the database in DB_URL (production): run it yourself.
import mongoose from 'mongoose';
import Post from '../src/modules/posts/post.model.ts';

async function main() {
  if (!process.env.DB_URL) throw new Error('DB_URL is not set (see .env.example).');
  await mongoose.connect(process.env.DB_URL);
  try {
    // An update pipeline, on the driver's collection: Mongoose would cast it as a plain update.
    const result = await Post.collection.updateMany({ createdAt: { $exists: false } }, [
      { $set: { createdAt: { $toDate: '$_id' }, updatedAt: { $toDate: '$_id' } } },
    ]);
    console.log(`Backfilled createdAt/updatedAt on ${result.modifiedCount} posts.`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('posts:backfill-dates failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

// npm run ai:create-index
// Creates the Atlas Vector Search index on post_chunks and the regular postId index, or updates the
// vector index when its definition differs (e.g. the authorId filter field), then polls until it is
// queryable. Never run at server start. Writes to the remote cluster. After adding authorId, run
// npm run ai:reindex too: chunks indexed before carry no authorId.
import mongoose from 'mongoose';
import { getConfig, CHUNK_COLLECTION } from '../src/modules/ai/config.ts';

const TIMEOUT_MS = 5 * 60 * 1000;
const POLL_MS = 5000;

async function main() {
  const cfg = getConfig();
  if (!process.env.DB_URL) throw new Error('DB_URL is not set (see .env.example).');
  await mongoose.connect(process.env.DB_URL);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    const existing = await db.listCollections({ name: CHUNK_COLLECTION }).toArray();
    if (existing.length === 0) await db.createCollection(CHUNK_COLLECTION);
    const coll = db.collection(CHUNK_COLLECTION);

    await coll.createIndex({ postId: 1 });
    console.log(`Regular index on ${CHUNK_COLLECTION}.postId: ok`);

    // Filter fields: postId, and authorId for the author filter (by user id, never by display name).
    const definition = {
      fields: [
        { type: 'vector', path: 'embedding', numDimensions: cfg.embeddingDims, similarity: 'cosine' },
        { type: 'filter', path: 'postId' },
        { type: 'filter', path: 'authorId' },
      ],
    };
    type Field = { type?: string; path?: string; numDimensions?: number; similarity?: string };
    const [found] = (await coll.listSearchIndexes(cfg.vectorIndex).toArray()) as { latestDefinition?: { fields?: Field[] } }[];
    // Compared field by field: Atlas may return the definition with its keys in another order.
    const key = (f: Field) => [f.type, f.path, f.numDimensions ?? '', f.similarity ?? ''].join(':');
    const wanted = definition.fields.map(key).sort().join('|');
    const current = (found?.latestDefinition?.fields ?? []).map(key).sort().join('|');
    if (!found) {
      await coll.createSearchIndex({ name: cfg.vectorIndex, type: 'vectorSearch', definition });
      console.log(`Vector index "${cfg.vectorIndex}" requested (${cfg.embeddingDims} dimensions, cosine).`);
    } else if (current !== wanted) {
      await coll.updateSearchIndex(cfg.vectorIndex, definition);
      console.log(`Vector index "${cfg.vectorIndex}" update requested (filters: postId, authorId).`);
    } else {
      console.log(`Vector index "${cfg.vectorIndex}" is up to date.`);
    }

    const deadline = Date.now() + TIMEOUT_MS;
    for (;;) {
      const [index] = (await coll.listSearchIndexes(cfg.vectorIndex).toArray()) as { queryable?: boolean; status?: string }[];
      if (index?.queryable) {
        console.log(`Vector index "${cfg.vectorIndex}" is queryable.`);
        return;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `Timed out after 5 minutes waiting for "${cfg.vectorIndex}" to become queryable. Check the Atlas UI (status: ${index?.status ?? 'unknown'}).`,
        );
      }
      console.log(`Waiting for index (status: ${index?.status ?? 'pending'})...`);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('ai:create-index failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

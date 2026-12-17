import mongoose from 'mongoose';
import type { Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApp } from './app.ts';
import { getAiDeps } from './modules/ai/container.ts';
import { closeDb, initDb } from './modules/auth/db/index.ts';
import { jwtSecret } from './modules/auth/auth.config.ts';
import { describeError } from './shared/http/errorLog.ts';
import { drainIndexing, pendingIndexing, setIndexJobStore, startIndexWorker, stopIndexWorker } from './modules/posts/indexQueue.ts';
import { MongoIndexJobStore } from './modules/posts/indexJobStore.ts';
import { MongoCounterStore, setCounterStore } from './shared/http/counterStore.ts';

const DB_URL = process.env.DB_URL;
const port = process.env.PORT || 5050;
const SHUTDOWN_TIMEOUT_MS = 10_000;
const INDEX_DRAIN_MS = 5_000;

// Loads the local embedding model in the background, so the first post write or search does not
// wait for the download. A failure is only logged: the model is loaded again on first use.
function warmUpEmbeddings() {
  getAiDeps()
    .embeddings.embedQuery('warm-up')
    .then(
      () => console.log('Embedding model ready'),
      (err: unknown) => console.error('[ai] embedding model warm-up failed:', (err as Error).message),
    );
}

// Stops taking connections, lets open requests finish (streams included, up to a timeout), then
// closes the database connection.
function handleShutdown(server: Server) {
  let stopping = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received, shutting down`);
    const force = setTimeout(() => {
      console.error('Shutdown timed out, closing open connections');
      server.closeAllConnections();
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections();
    });
    stopIndexWorker();
    // Index jobs still queued get a moment. Whatever is left stays in MongoDB and is picked up by
    // the next start; npm run ai:reindex rebuilds the index if it ever falls behind.
    const queued = await pendingIndexing();
    if (queued > 0) {
      console.log(`Waiting for ${queued} index job(s)`);
      await Promise.race([drainIndexing(), sleep(INDEX_DRAIN_MS)]);
    }
    await Promise.allSettled([mongoose.disconnect(), closeDb()]);
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

async function startApp() {
  if (!DB_URL) {
    throw new Error('DB_URL is not set. Create a .env file (see .env.example).');
  }
  jwtSecret(); // fails fast in production without JWT_SECRET
  await mongoose.connect(DB_URL);
  console.log('You successfully connected to MongoDB!');
  // Rate limits, login attempts and the mail cap survive restarts and deploys.
  const counters = new MongoCounterStore();
  await counters.ensureIndexes();
  setCounterStore(counters);
  // RAG index jobs survive restarts and deploys; unfinished ones are picked up here.
  const indexJobs = new MongoIndexJobStore();
  await indexJobs.ensureIndexes();
  setIndexJobStore(indexJobs);
  await startIndexWorker();
  // Users (PostgreSQL); migrations run here, before the server takes requests.
  await initDb();

  const server = createApp().listen(port, (err?: Error) => {
    if (err) throw err;
    console.log(`Listening on port ${port}`);
  });
  handleShutdown(server);
  warmUpEmbeddings();
}

startApp().catch((err: unknown) => {
  // e.g. "Failed query: ... -> connect ECONNREFUSED [ECONNREFUSED]" for an unreachable PostgreSQL.
  console.error(`Failed to start the app: ${describeError(err)}`);
  process.exit(1);
});

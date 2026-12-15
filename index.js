import mongoose from 'mongoose';
import { createApp } from './app.js';
import { getAiDeps } from './ai/container.js';

const DB_URL = process.env.DB_URL;
const port = process.env.PORT || 5050;
const SHUTDOWN_TIMEOUT_MS = 10_000;

// Loads the local embedding model in the background, so the first post write or search does not
// wait for the download. A failure is only logged: the model is loaded again on first use.
function warmUpEmbeddings() {
  getAiDeps()
    .embeddings.embedQuery('warm-up')
    .then(
      () => console.log('Embedding model ready'),
      (err) => console.error('[ai] embedding model warm-up failed:', err.message),
    );
}

// Stops taking connections, lets open requests finish (streams included, up to a timeout), then
// closes the database connection.
function handleShutdown(server) {
  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received, shutting down`);
    const force = setTimeout(() => {
      console.error('Shutdown timed out, closing open connections');
      server.closeAllConnections();
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeIdleConnections();
    });
    await mongoose.disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

async function startApp() {
  if (!DB_URL) {
    throw new Error('DB_URL is not set. Create a .env file (see .env.example).');
  }
  await mongoose.connect(DB_URL);
  console.log('You successfully connected to MongoDB!');

  const server = createApp().listen(port, (err) => {
    if (err) throw err;
    console.log(`Listening on port ${port}`);
  });
  handleShutdown(server);
  warmUpEmbeddings();
}

startApp().catch((err) => {
  console.error('Failed to start the app:', err.message);
  process.exit(1);
});

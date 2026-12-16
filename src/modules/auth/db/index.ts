import { connectPglite, connectPostgres, type Database, type DbHandle } from './client.ts';

// The app's PostgreSQL connection, opened once at startup (src/index.ts) and replaced in tests.
//   DATABASE_URL set         -> postgres.js (production: Neon or any Postgres)
//   unset, not production    -> PGlite in .data/pglite (local runs need no Postgres server)
//   unset, production        -> startup error
let current: DbHandle | undefined;

export async function initDb(env = process.env): Promise<DbHandle> {
  const url = env.DATABASE_URL?.trim();
  if (url) {
    current = await connectPostgres(url);
    console.log('Connected to PostgreSQL');
  } else if (env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL is not set');
  } else {
    const dir = env.PGLITE_DIR || '.data/pglite';
    current = await connectPglite(dir);
    console.log(`Using PGlite in ${dir} (no DATABASE_URL set)`);
  }
  return current;
}

export function getDb(): Database {
  if (!current) throw new Error('The database is not initialized');
  return current.db;
}

// Tests: an in-memory PGlite from connectPglite(), or undefined to reset.
export function setDb(handle: DbHandle | undefined): void {
  current = handle;
}

export async function closeDb(): Promise<void> {
  await current?.close();
  current = undefined;
}

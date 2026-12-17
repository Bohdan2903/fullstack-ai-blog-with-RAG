import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema.ts';

// The app talks to PostgreSQL through Drizzle. Production uses postgres.js with DATABASE_URL (e.g. a
// Neon database); tests and local runs without DATABASE_URL use PGlite, a real Postgres compiled to
// WebAssembly that runs in-process. Both give the same query API, typed once here.
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

// fileURLToPath, not URL.pathname: on Windows the latter gives "/C:/…", a path fs cannot open,
// so the migrations were found on Linux (and in CI) but not on a Windows machine.
export const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));

export interface DbHandle {
  db: Database;
  close(): Promise<void>;
}

// postgres.js + migrations. A small pool that closes idle connections, so a serverless database can
// scale to zero between requests.
export async function connectPostgres(url: string): Promise<DbHandle> {
  const { default: postgres } = await import('postgres');
  const { drizzle } = await import('drizzle-orm/postgres-js');
  const { migrate } = await import('drizzle-orm/postgres-js/migrator');
  const client = postgres(url, { max: 5, idle_timeout: 20, connect_timeout: 10 });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return { db, close: () => client.end({ timeout: 5 }) };
}

// PGlite + migrations: in memory without `dataDir`, or persisted in a folder. A dev dependency, so it
// is imported only here, never in production.
export async function connectPglite(dataDir?: string): Promise<DbHandle> {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  // PGlite does not create missing parent directories, and the default is ".data/pglite": on a
  // fresh clone - and in the browser-test job - the whole path is missing and the first query
  // fails with ENOENT instead of a clear error.
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const client = new PGlite(dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return { db, close: () => client.close() };
}

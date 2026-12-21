import express, { type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { sql } from 'drizzle-orm';
import { getDb } from './modules/auth/db/index.ts';
import fileUpload from 'express-fileupload';
import cookieParser from 'cookie-parser';
import router from './routes.ts';
import { fileStorage } from './shared/storage/index.ts';
import { MAX_UPLOAD_BYTES } from './modules/posts/files.service.ts';
import { errorHandler, notFound } from './shared/http/errorHandler.ts';

// TRUST_PROXY is Express's "trust proxy" setting: "true", a hop count such as "1", or a list of
// addresses/subnets. Set it behind a reverse proxy, so req.ip (used by the AI rate limit) is the
// client and not the proxy. Unset, X-Forwarded-For is ignored.
function trustProxySetting(raw: string | undefined): boolean | number | string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

const mongooseConnected = () => mongoose.connection.readyState === 1;

// One round trip to PostgreSQL (users, sessions). Wakes a suspended Neon compute, so only the deep
// check runs it, never the Docker healthcheck.
const pingPostgres = async () => {
  await getDb().execute(sql`select 1`);
};

// Below the Docker and deploy check timeouts (5 s), above a Neon cold start (usually under 1 s).
const POSTGRES_TIMEOUT_MS = 3000;

async function postgresUp(ping: () => Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    await Promise.race([ping(), timeout]);
    return true;
  } catch (err) {
    console.warn(`[health] PostgreSQL check failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const upDown = (up: boolean) => (up ? 'up' : 'down');

// GET /api/health/live, for the Docker healthcheck every 30 s: the MongoDB connection state, which
// costs no I/O. It does not query PostgreSQL: a query every 30 s would keep a Neon compute from
// ever suspending (and use up the free tier's compute hours).
function liveHandler(isMongoReady: () => boolean) {
  return (_req: Request, res: Response) => {
    const mongo = isMongoReady();
    res.status(mongo ? 200 : 503).json({ status: mongo ? 'ok' : 'unavailable', mongo: upDown(mongo) });
  };
}

// GET /api/health, for deploy checks and monitors: MongoDB and a PostgreSQL round trip. 503 if either
// is down. It never touches a model or an API key.
function healthHandler(isMongoReady: () => boolean, ping: () => Promise<void>, timeoutMs: number) {
  return async (_req: Request, res: Response) => {
    const mongo = isMongoReady();
    const postgres = await postgresUp(ping, timeoutMs);
    const ok = mongo && postgres;
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'unavailable', mongo: upDown(mongo), postgres: upDown(postgres) });
  };
}

// Builds the Express app without connecting to the database or listening.
// index.ts connects and listens; tests import createApp() directly. The health checks are
// replaceable so tests can check the health endpoints without the databases.
export interface AppOptions {
  isMongoReady?: () => boolean;
  pingPostgres?: () => Promise<void>;
  postgresTimeoutMs?: number;
}

export function createApp({
  isMongoReady = mongooseConnected,
  pingPostgres: ping = pingPostgres,
  postgresTimeoutMs = POSTGRES_TIMEOUT_MS,
}: AppOptions = {}) {
  const app = express();

  const trustProxy = trustProxySetting(process.env.TRUST_PROXY);
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);

  app.get('/api/health/live', liveHandler(isMongoReady));
  app.get('/api/health', healthHandler(isMongoReady, ping, postgresTimeoutMs));
  // Posts may have 100 000 characters (posts.schemas.ts): Cyrillic takes 2 bytes a character, emoji 4,
  // plus JSON escapes, so the 100 KB default would refuse long posts sent as JSON (413).
  // A chat message may carry a voice recording: up to MAX_VOICE_BYTES (ai/voice.ts) as base64, a
  // third larger. Parsed here first; the general parser then skips a body that is already read.
  app.use('/api/ai/chat', express.json({ limit: '1mb' }));
  app.use(express.json({ limit: '512kb' }));
  // The refresh token cookie (/api/auth).
  app.use(cookieParser());
  // Uploaded pictures at /<name>, served by the file storage (local disk: express.static).
  app.use(fileStorage.handler());
  // Over the limit the file is cut and marked `truncated`; FileService answers 413.
  app.use(fileUpload({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }));
  app.use('/api', router);
  app.use('/api', notFound);
  app.use(errorHandler);

  return app;
}

import express, { type Request, type Response } from 'express';
import mongoose from 'mongoose';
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

// Liveness and readiness for Docker, load balancers and deploy checks: 200 while the database
// connection is up, 503 otherwise. It never touches a model or an API key.
function healthHandler(isDbReady: () => boolean) {
  return (req: Request, res: Response) => {
    const dbUp = isDbReady();
    res.status(dbUp ? 200 : 503).json({ status: dbUp ? 'ok' : 'unavailable', db: dbUp ? 'up' : 'down' });
  };
}

// Builds the Express app without connecting to the database or listening.
// index.ts connects and listens; tests import createApp() directly. isDbReady is replaceable so
// tests can check the health endpoint without MongoDB.
export interface AppOptions {
  isDbReady?: () => boolean;
}

export function createApp({ isDbReady = mongooseConnected }: AppOptions = {}) {
  const app = express();

  const trustProxy = trustProxySetting(process.env.TRUST_PROXY);
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);

  app.get('/api/health', healthHandler(isDbReady));
  // Posts may have 100 000 characters (posts.schemas.ts): Cyrillic takes 2 bytes a character, emoji 4,
// plus JSON escapes, so the 100 KB default would refuse long posts sent as JSON (413).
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

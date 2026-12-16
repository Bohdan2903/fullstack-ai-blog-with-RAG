import express from 'express';
import mongoose from 'mongoose';
import fileUpload from 'express-fileupload';
import router from './router.js';
import { STATIC_DIR, MAX_UPLOAD_BYTES } from './FileService.js';
import { errorHandler, notFound } from './errorHandler.js';

// Uploaded files are images, but files stored before the type check may not be. nosniff keeps the
// browser on the served type, and the sandbox CSP stops any HTML among them from running scripts.
function staticHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
}

// TRUST_PROXY is Express's "trust proxy" setting: "true", a hop count such as "1", or a list of
// addresses/subnets. Set it behind a reverse proxy, so req.ip (used by the AI rate limit) is the
// client and not the proxy. Unset, X-Forwarded-For is ignored.
function trustProxySetting(raw) {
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
function healthHandler(isDbReady) {
  return (req, res) => {
    const dbUp = isDbReady();
    res.status(dbUp ? 200 : 503).json({ status: dbUp ? 'ok' : 'unavailable', db: dbUp ? 'up' : 'down' });
  };
}

// Builds the Express app without connecting to the database or listening.
// index.js connects and listens; tests import createApp() directly. isDbReady is replaceable so
// tests can check the health endpoint without MongoDB.
export function createApp({ isDbReady = mongooseConnected } = {}) {
  const app = express();

  const trustProxy = trustProxySetting(process.env.TRUST_PROXY);
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);

  app.get('/api/health', healthHandler(isDbReady));
  app.use(express.json());
  app.use(express.static(STATIC_DIR, { setHeaders: staticHeaders }));
  // Over the limit the file is cut and marked `truncated`; FileService answers 413.
  app.use(fileUpload({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }));
  app.use('/api', router);
  app.use('/api', notFound);
  app.use(errorHandler);

  return app;
}

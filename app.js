import express from 'express';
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

// Builds the Express app without connecting to the database or listening.
// index.js connects and listens; tests import createApp() directly.
export function createApp() {
  const app = express();

  app.use(express.json());
  app.use(express.static(STATIC_DIR, { setHeaders: staticHeaders }));
  // Over the limit the file is cut and marked `truncated`; FileService answers 413.
  app.use(fileUpload({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }));
  app.use('/api', router);
  app.use('/api', notFound);
  app.use(errorHandler);

  return app;
}

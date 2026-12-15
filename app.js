import express from 'express';
import fileUpload from 'express-fileupload';
import router from './router.js';

// Builds the Express app without connecting to the database or listening.
// index.js connects and listens; tests import createApp() directly.
export function createApp() {
  const app = express();

  app.use(express.json());
  app.use(express.static('static'));
  app.use(fileUpload({}));
  app.use('/api', router);

  return app;
}

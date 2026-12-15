import HttpError from './HttpError.js';

// Unknown /api routes answer JSON, not Express's HTML page.
export function notFound(req, res) {
  res.status(404).json({ message: 'Not found' });
}

// One place for errors thrown by route handlers (Express 5 forwards rejected promises here).
// Client errors keep their message; anything else is logged and answered with a generic text,
// so internal details (driver errors, stack traces) never reach the client.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    console.error(err);
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ message: err.message });
    return;
  }
  // Invalid ObjectId or failed schema validation.
  if (err.name === 'CastError' || err.name === 'ValidationError') {
    res.status(400).json({ message: err.message });
    return;
  }
  // Malformed or oversized JSON body (body-parser sets status and expose).
  if (err.expose && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ message: err.type === 'entity.parse.failed' ? 'Invalid JSON body' : err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ message: 'Internal server error' });
}

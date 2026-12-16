import type { NextFunction, Request, Response } from 'express';
import HttpError from './HttpError.ts';
import { describeError, isDatabaseUnavailable, stackFrames } from './errorLog.ts';

// Errors that reach the handler: ours, Mongoose's (CastError, ValidationError) and body-parser's,
// which carry `status`, `expose` and `type`.
interface ThrownError extends Error {
  status?: number;
  expose?: boolean;
  type?: string;
}

// The log line for an unexpected error: the route (without the query string, which may hold a
// token) and a description without query parameters.
function logError(req: Request, err: unknown) {
  console.error(`[error] ${req.method} ${req.path}: ${describeError(err)}\n${stackFrames(err)}`);
}

// Unknown /api routes answer JSON, not Express's HTML page.
export function notFound(req: Request, res: Response) {
  res.status(404).json({ message: 'Not found' });
}

// One place for errors thrown by route handlers (Express 5 forwards rejected promises here).
// Client errors keep their message; anything else is logged and answered with a generic text,
// so internal details (driver errors, stack traces) never reach the client.
// Express recognises an error handler by its four parameters, so `next` stays even though unused.
export function errorHandler(err: ThrownError, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) {
    logError(req, err);
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    // A 5xx we could not name (an AI provider failure, 502) is worth an [error] line; a 503 such as
    // "mail is off" or an overloaded model is an expected state, and its thrower logs it if needed.
    if (err.status === 500 || err.status === 502) logError(req, err.cause ?? err);
    if (err.headers) res.set(err.headers);
    res.status(err.status).json(err.errors ? { message: err.message, errors: err.errors } : { message: err.message });
    return;
  }
  // Invalid ObjectId or failed schema validation.
  if (err.name === 'CastError' || err.name === 'ValidationError') {
    res.status(400).json({ message: err.message });
    return;
  }
  // Malformed or oversized JSON body (body-parser sets status and expose).
  const status = err.status;
  if (err.expose && Number.isInteger(status) && status !== undefined && status >= 400 && status < 500) {
    const message =
      err.type === 'entity.parse.failed' ? 'Invalid JSON body' : err.type === 'entity.too.large' ? 'Request body is too large' : err.message;
    res.status(status).json({ message });
    return;
  }
  logError(req, err);
  // A database that cannot be reached is temporary: 503 tells the client to try again.
  if (isDatabaseUnavailable(err)) {
    res.set('Retry-After', '5');
    res.status(503).json({ message: 'The service is temporarily unavailable. Try again in a moment.' });
    return;
  }
  res.status(500).json({ message: 'Internal server error' });
}

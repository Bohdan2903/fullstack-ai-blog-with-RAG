import type { NextFunction, Request, Response } from 'express';
import HttpError from './HttpError.ts';

// Errors that reach the handler: ours, Mongoose's (CastError, ValidationError) and body-parser's,
// which carry `status`, `expose` and `type`.
interface ThrownError extends Error {
  status?: number;
  expose?: boolean;
  type?: string;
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
    console.error(err);
    res.end();
    return;
  }
  if (err instanceof HttpError) {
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
    res.status(status).json({ message: err.type === 'entity.parse.failed' ? 'Invalid JSON body' : err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ message: 'Internal server error' });
}

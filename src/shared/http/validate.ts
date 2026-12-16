import type { RequestHandler } from 'express';
import type { z } from 'zod';
import HttpError, { type FieldError } from './HttpError.ts';

// Validates req.body with a zod schema and replaces it with the parsed value (trimmed, lower-cased,
// unknown keys dropped), so handlers read typed, clean input. A failure is a 400 with one entry per
// field: { message: 'Invalid request body', errors: [{ field, message }] }.
export function validateBody(schema: z.ZodType): RequestHandler {
  return (req, _res, next) => {
    // No body (or not JSON) counts as empty, so every required field gets its own message. A body
    // that is JSON but not an object (an array, a string) cannot have fields at all.
    const body: unknown = req.body ?? {};
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      next(new HttpError(400, 'The request body must be a JSON object'));
      return;
    }
    const result = schema.safeParse(body);
    if (!result.success) {
      const errors: FieldError[] = result.error.issues.map((issue) => ({
        field: issue.path.join('.') || '(body)',
        message: issue.message,
      }));
      next(new HttpError(400, 'Invalid request body', errors));
      return;
    }
    req.body = result.data;
    next();
  };
}

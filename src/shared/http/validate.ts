import type { RequestHandler } from 'express';
import type { z } from 'zod';
import HttpError, { type FieldError } from './HttpError.ts';

// Validates req.body with a zod schema and replaces it with the parsed value (trimmed, lower-cased,
// unknown keys dropped), so handlers read typed, clean input. A failure is a 400 with one entry per
// field: { message: 'Invalid request body', errors: [{ field, message }] }.
export function validateBody(schema: z.ZodType): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body ?? {});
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

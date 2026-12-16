import { z } from 'zod';
import HttpError from '../../shared/http/HttpError.ts';
import { parseTags } from './tags.ts';

// Request bodies of the post routes (JSON, or the text fields of a multipart form). Only these
// fields get through: `author`, `authorId`, `picture`, `_id` on create, `__v`, and update operators
// such as `$set` are dropped. The author is the logged-in user, set by the service.

// Missing and non-text values get different messages.
const textError = (label: string) => (issue: { input?: unknown }) =>
  issue.input === undefined ? `${label} is required` : `${label} must be text`;

const title = z
  .string({ error: textError('Title') })
  .trim()
  .min(1, 'Title is required')
  .max(200, 'Title must be at most 200 characters');
const content = z
  .string({ error: textError('Content') })
  .trim()
  .min(1, 'Content is required')
  .max(100_000, 'Content must be at most 100000 characters');

// An array or a comma-separated string (multipart), normalized by tags.ts; its rules become a
// field error. An empty value clears the tags.
const tags = z.unknown().transform((raw, ctx) => {
  try {
    return parseTags(raw);
  } catch (err) {
    ctx.addIssue({ code: 'custom', message: err instanceof HttpError ? err.message : 'Invalid tags' });
    return z.NEVER;
  }
});

export const createPostSchema = z.object({
  title,
  content,
  tags: tags.optional(),
});

// Partial update: only the fields that are sent change. The post is the one in the path
// (PUT /api/posts/:id); an `_id` in the body is dropped like any unknown field.
export const updatePostSchema = z.object({
  title: title.optional(),
  content: content.optional(),
  tags: tags.optional(),
});

// The old form, PUT /api/posts with `_id` in the body, kept for one release so pages loaded before
// the deploy can still save. Remove it with the next release.
export const legacyUpdatePostSchema = updatePostSchema.extend({
  _id: z.string({ error: 'id not provided' }).trim().min(1, 'id not provided'),
});

export type CreatePostInput = z.infer<typeof createPostSchema>;
export type UpdatePostInput = z.infer<typeof updatePostSchema>;
export type LegacyUpdatePostInput = z.infer<typeof legacyUpdatePostSchema>;

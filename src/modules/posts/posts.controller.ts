import type { Request, Response } from 'express';
import PostService, { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from './posts.service.ts';
import HttpError from '../../shared/http/HttpError.ts';
import { currentUser } from '../auth/auth.middleware.ts';
import type { CreatePostInput, LegacyUpdatePostInput, UpdatePostInput } from './posts.schemas.ts';

type IdParams = { id: string };

// A positive whole number from the query string, `fallback` when absent.
function positiveInt(value: unknown, name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    throw new HttpError(400, `${name} must be a whole number from 1 to ${max}`);
  }
  return Number(value);
}


// Errors are thrown, not caught here: Express 5 passes a rejected handler to errorHandler.ts.
class PostController {
  // Bodies are validated by posts.schemas.ts (posts.routes.ts) before they get here.
  async create(req: Request<object, unknown, CreatePostInput>, res: Response) {
    const post = await PostService.create(req.body, req.files?.picture, currentUser(req));
    res.status(201).json(post);
  }

  // ?page=2&limit=10&tag=rag -> { items, total, page, limit, pages }
  async getAll(req: Request, res: Response) {
    const { tag } = req.query;
    if (tag !== undefined && typeof tag !== 'string') throw new HttpError(400, 'tag must be a single value');
    const page = positiveInt(req.query.page, 'page', 1, 10_000);
    const limit = positiveInt(req.query.limit, 'limit', DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    res.json(await PostService.list({ page, limit, tag: tag || undefined }));
  }

  async tags(req: Request, res: Response) {
    res.json(await PostService.tags());
  }

  async getOne(req: Request<IdParams>, res: Response) {
    const post = await PostService.getOne(req.params.id);
    if (!post) throw new HttpError(404, 'Post not found');
    res.json(post);
  }

  // PUT /api/posts/:id, JSON or multipart/form-data (optional `picture` file, FR-24).
  async update(req: Request<IdParams, unknown, UpdatePostInput>, res: Response) {
    const updated = await PostService.update(req.params.id, req.body, req.files?.picture, currentUser(req));
    if (!updated) throw new HttpError(404, 'Post not found');
    res.json(updated);
  }

  // PUT /api/posts with `_id` in the body: the old form, for one release (posts.schemas.ts).
  async legacyUpdate(req: Request<object, unknown, LegacyUpdatePostInput>, res: Response) {
    const { _id: id, ...changes } = req.body;
    const updated = await PostService.update(id, changes, req.files?.picture, currentUser(req));
    if (!updated) throw new HttpError(404, 'Post not found');
    res.json(updated);
  }

  async delete(req: Request<IdParams>, res: Response) {
    const post = await PostService.delete(req.params.id, currentUser(req));
    if (!post) throw new HttpError(404, 'Post not found');
    res.json(post);
  }
}

export default new PostController();

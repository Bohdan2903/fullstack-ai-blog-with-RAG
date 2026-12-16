import type { Request, Response } from 'express';
import PostService from './posts.service.ts';
import HttpError from '../../shared/http/HttpError.ts';

type IdParams = { id: string };

// Errors are thrown, not caught here: Express 5 passes a rejected handler to errorHandler.ts.
class PostController {
  async create(req: Request, res: Response) {
    const post = await PostService.create(req.body, req.files?.picture);
    res.status(201).json(post);
  }

  // ?tag=rag filters by one tag.
  async getAll(req: Request, res: Response) {
    const { tag } = req.query;
    if (tag !== undefined && typeof tag !== 'string') throw new HttpError(400, 'tag must be a single value');
    res.json(await PostService.getAll(tag || undefined));
  }

  async tags(req: Request, res: Response) {
    res.json(await PostService.tags());
  }

  async getOne(req: Request<IdParams>, res: Response) {
    const post = await PostService.getOne(req.params.id);
    if (!post) throw new HttpError(404, 'Post not found');
    res.json(post);
  }

  // JSON or multipart/form-data (optional `picture` file, FR-24).
  async update(req: Request, res: Response) {
    const id: unknown = req.body?._id;
    if (typeof id !== 'string' || !id) throw new HttpError(400, 'id not provided');
    const updated = await PostService.update(id, req.body, req.files?.picture);
    if (!updated) throw new HttpError(404, 'Post not found');
    res.json(updated);
  }

  async delete(req: Request<IdParams>, res: Response) {
    const post = await PostService.delete(req.params.id);
    if (!post) throw new HttpError(404, 'Post not found');
    res.json(post);
  }
}

export default new PostController();

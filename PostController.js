import PostService from './PostService.js';
import HttpError from './HttpError.js';

// Errors are thrown, not caught here: Express 5 passes a rejected handler to errorHandler.js.
class PostController {
  async create(req, res) {
    const post = await PostService.create(req.body, req.files?.picture);
    res.status(201).json(post);
  }

  async getAll(req, res) {
    res.json(await PostService.getAll());
  }

  async getOne(req, res) {
    const post = await PostService.getOne(req.params.id);
    if (!post) throw new HttpError(404, 'Post not found');
    res.json(post);
  }

  // JSON or multipart/form-data (optional `picture` file, FR-24).
  async update(req, res) {
    const id = req.body?._id;
    if (typeof id !== 'string' || !id) throw new HttpError(400, 'id not provided');
    const updated = await PostService.update(id, req.body, req.files?.picture);
    if (!updated) throw new HttpError(404, 'Post not found');
    res.json(updated);
  }

  async delete(req, res) {
    const post = await PostService.delete(req.params.id);
    if (!post) throw new HttpError(404, 'Post not found');
    res.json(post);
  }
}

export default new PostController();

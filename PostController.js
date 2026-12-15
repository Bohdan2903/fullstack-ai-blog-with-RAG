import PostService from './PostService.js';

function handleError(res, err) {
  // Invalid ObjectId or failed schema validation -> client error
  if (err.name === 'CastError' || err.name === 'ValidationError') {
    return res.status(400).json({ message: err.message });
  }
  console.error(err);
  return res.status(500).json({ message: err.message });
}

class PostController {
  async create(req, res) {
    try {
      const post = await PostService.create(req.body, req.files?.picture);
      return res.status(201).json(post);
    } catch (err) {
      return handleError(res, err);
    }
  }

  async getAll(req, res) {
    try {
      const posts = await PostService.getAll();
      return res.json(posts);
    } catch (err) {
      return handleError(res, err);
    }
  }

  async getOne(req, res) {
    try {
      const { id } = req.params;
      const post = await PostService.getOne(id);
      if (!post) {
        return res.status(404).json({ message: 'Post not found' });
      }
      return res.json(post);
    } catch (err) {
      return handleError(res, err);
    }
  }

  // JSON or multipart/form-data (optional `picture` file, FR-24).
  async update(req, res) {
    try {
      const post = req.body;
      if (!post?._id) {
        return res.status(400).json({ message: 'id not provided' });
      }
      const updatedPost = await PostService.update(post, req.files?.picture);
      if (!updatedPost) {
        return res.status(404).json({ message: 'Post not found' });
      }
      return res.json(updatedPost);
    } catch (err) {
      return handleError(res, err);
    }
  }

  async delete(req, res) {
    try {
      const { id } = req.params;
      const post = await PostService.delete(id);
      if (!post) {
        return res.status(404).json({ message: 'Post not found' });
      }
      return res.json(post);
    } catch (err) {
      return handleError(res, err);
    }
  }
}

export default new PostController();

import Post from './Post.js';
import FileService from './FileService.js';
import { getAiDeps } from './ai/container.js';

// Index updates run after the write. A failure is logged and never changes the response (FR-6).
async function indexSafely(action, task) {
  try {
    await task(getAiDeps().indexer);
  } catch (err) {
    console.error(`[ai-index] ${action} failed:`, err.message);
  }
}

class PostService {
  async create(post, picture) {
    const fileName = picture ? await FileService.saveFile(picture) : undefined;
    const created = await Post.create({ ...post, picture: fileName });
    await indexSafely('index', (indexer) => indexer.indexPost(created.toObject()));
    return created;
  }

  async getAll() {
    return Post.find();
  }

  async getOne(id) {
    if (!id) {
      throw new Error('id not provided');
    }
    return Post.findById(id);
  }

  async update(post, picture) {
    if (!post._id) {
      throw new Error('id not provided');
    }
    const changes = { ...post };
    // Without a file the picture stays as it is (FR-24).
    if (picture) {
      changes.picture = await FileService.saveFile(picture);
    }
    const updated = await Post.findByIdAndUpdate(post._id, changes, {
      returnDocument: 'after',
      runValidators: true,
    });
    if (updated) {
      await indexSafely('reindex', (indexer) => indexer.reindexPost(updated.toObject()));
    }
    return updated;
  }

  async delete(id) {
    if (!id) {
      throw new Error('id not provided');
    }
    const deleted = await Post.findByIdAndDelete(id);
    if (deleted) {
      await indexSafely('remove', (indexer) => indexer.removePost(id));
    }
    return deleted;
  }
}

export default new PostService();

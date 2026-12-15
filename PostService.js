import Post from './Post.js';
import FileService from './FileService.js';
import { getAiDeps } from './ai/container.js';

// The only fields a client may write. Everything else in the body (`_id`, `picture`, `__v`, and
// update operators such as `$rename` or `$inc`) is dropped before it reaches MongoDB.
const WRITABLE_FIELDS = ['author', 'title', 'content'];

function pickFields(body) {
  const fields = {};
  for (const key of WRITABLE_FIELDS) {
    if (typeof body?.[key] === 'string') fields[key] = body[key];
  }
  return fields;
}

// Index updates run after the write. A failure is logged and never changes the response (FR-6).
async function indexSafely(action, task) {
  try {
    await task(getAiDeps().indexer);
  } catch (err) {
    console.error(`[ai-index] ${action} failed:`, err.message);
  }
}

class PostService {
  async create(body, picture) {
    const fields = pickFields(body);
    if (picture) fields.picture = await FileService.saveFile(picture);
    let created;
    try {
      created = await Post.create(fields);
    } catch (err) {
      await FileService.removeFile(fields.picture);
      throw err;
    }
    await indexSafely('index', (indexer) => indexer.indexPost(created.toObject()));
    return created;
  }

  async getAll() {
    return Post.find();
  }

  async getOne(id) {
    return Post.findById(id);
  }

  // Partial update: only the fields that are sent change. Without a file the picture stays (FR-24);
  // with one, the new file replaces the old, which is then deleted.
  async update(id, body, picture) {
    const changes = pickFields(body);
    let previousPicture;
    if (picture) {
      previousPicture = (await Post.findById(id))?.picture;
      changes.picture = await FileService.saveFile(picture);
    }
    let updated;
    try {
      updated = await Post.findByIdAndUpdate(id, { $set: changes }, { returnDocument: 'after', runValidators: true });
    } catch (err) {
      await FileService.removeFile(changes.picture);
      throw err;
    }
    if (!updated) {
      await FileService.removeFile(changes.picture);
      return null;
    }
    if (changes.picture && previousPicture !== changes.picture) await FileService.removeFile(previousPicture);
    await indexSafely('reindex', (indexer) => indexer.reindexPost(updated.toObject()));
    return updated;
  }

  async delete(id) {
    const deleted = await Post.findByIdAndDelete(id);
    if (deleted) {
      await FileService.removeFile(deleted.picture);
      await indexSafely('remove', (indexer) => indexer.removePost(id));
    }
    return deleted;
  }
}

export default new PostService();

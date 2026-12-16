import type { UploadedFile } from 'express-fileupload';
import Post, { type PostFields } from './post.model.ts';
import FileService from './files.service.ts';
import { normalizeTag, parseTags } from './tags.ts';
import { getAiDeps } from '../ai/container.js';

type Indexer = ReturnType<typeof getAiDeps>['indexer'];
type Picture = UploadedFile | UploadedFile[] | undefined;

// The only fields a client may write. Everything else in the body (`_id`, `picture`, `__v`, and
// update operators such as `$rename` or `$inc`) is dropped before it reaches MongoDB.
const WRITABLE_FIELDS = ['author', 'title', 'content'] as const;
type WritableFields = Partial<Pick<PostFields, (typeof WRITABLE_FIELDS)[number] | 'picture' | 'tags'>>;

function pickFields(body: unknown): WritableFields {
  const fields: WritableFields = {};
  const source = (body ?? {}) as Record<string, unknown>;
  for (const key of WRITABLE_FIELDS) {
    const value = source[key];
    if (typeof value === 'string') fields[key] = value;
  }
  // Sent: replace the tags (an empty value clears them). Not sent: keep them.
  if (source.tags !== undefined) fields.tags = parseTags(source.tags);
  return fields;
}

export const DEFAULT_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 50;

export interface ListQuery {
  page: number;
  limit: number;
  tag?: string;
}

export interface TagCount {
  tag: string;
  count: number;
}

// Index updates run after the write. A failure is logged and never changes the response (FR-6).
async function indexSafely(action: string, task: (indexer: Indexer) => Promise<unknown>) {
  try {
    await task(getAiDeps().indexer);
  } catch (err) {
    console.error(`[ai-index] ${action} failed:`, (err as Error).message);
  }
}

class PostService {
  async create(body: unknown, picture: Picture) {
    const fields = pickFields(body);
    if (picture) fields.picture = await FileService.saveFile(picture);
    let created;
    try {
      created = await Post.create(fields);
    } catch (err) {
      await FileService.removeFile(fields.picture);
      throw err;
    }
    const post = created.toObject();
    await indexSafely('index', (indexer) => indexer.indexPost(post));
    return created;
  }

  // One page of posts, newest first, optionally only those with `tag`. A page past the end is
  // empty (the client shows a link back), not an error.
  async list({ page, limit, tag }: ListQuery) {
    const filter = tag ? { tags: normalizeTag(tag) } : {};
    const [items, total] = await Promise.all([
      Post.find(filter).sort({ _id: -1 }).skip((page - 1) * limit).limit(limit),
      Post.countDocuments(filter),
    ]);
    return { items, total, page, limit, pages: Math.ceil(total / limit) };
  }

  // The most used tags with their post counts, for the tag filter in the client.
  async tags(limit = 30): Promise<TagCount[]> {
    return Post.aggregate<TagCount>([
      { $unwind: '$tags' },
      { $group: { _id: '$tags', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: limit },
      { $project: { _id: 0, tag: '$_id', count: 1 } },
    ]);
  }

  async getOne(id: string) {
    return Post.findById(id);
  }

  // Partial update: only the fields that are sent change. Without a file the picture stays (FR-24);
  // with one, the new file replaces the old, which is then deleted.
  async update(id: string, body: unknown, picture: Picture) {
    const changes = pickFields(body);
    let previousPicture: string | null | undefined;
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
    const post = updated.toObject();
    await indexSafely('reindex', (indexer) => indexer.reindexPost(post));
    return updated;
  }

  async delete(id: string) {
    const deleted = await Post.findByIdAndDelete(id);
    if (deleted) {
      await FileService.removeFile(deleted.picture);
      await indexSafely('remove', (indexer) => indexer.removePost(id));
    }
    return deleted;
  }
}

export default new PostService();

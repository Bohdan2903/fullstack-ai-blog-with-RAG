import type { UploadedFile } from 'express-fileupload';
import Post, { type PostFields } from './post.model.ts';
import FileService from './files.service.ts';
import { normalizeTag } from './tags.ts';
import { getAiDeps } from '../ai/container.ts';
import HttpError from '../../shared/http/HttpError.ts';
import type { AuthUser } from '../auth/tokens.ts';
import { isLimited, PICTURES_NEED_VERIFIED_EMAIL, UNVERIFIED_POSTS_LIMIT_REACHED, unverifiedPostsPerDay } from '../auth/access.ts';
import { secondsUntilNextUtcDay } from '../ai/usageGuard.ts';
import mongoose from 'mongoose';
import type { CreatePostInput, UpdatePostInput } from './posts.schemas.ts';

type Indexer = ReturnType<typeof getAiDeps>['indexer'];
type Picture = UploadedFile | UploadedFile[] | undefined;

// What reaches MongoDB on a write. The body was already validated and cut down to title, content
// and tags by posts.schemas.ts; the author fields come from the logged-in user.
type WritableFields = Partial<Pick<PostFields, 'author' | 'authorId' | 'title' | 'content' | 'picture' | 'tags'>>;

// The owner, or an admin. Legacy posts without an owner: admins only.
export function canEdit(user: AuthUser, post: { authorId?: string | null }): boolean {
  return user.role === 'admin' || (Boolean(post.authorId) && post.authorId === user.id);
}

const NOT_YOURS = 'You can only change your own posts';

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

// Accounts with an unconfirmed email (auth/access.ts): no pictures, a few posts a day. Checked
// before anything is stored, so a refused request leaves no file behind.
async function checkLimitedWriter(user: AuthUser, picture: Picture, creating: boolean) {
  if (!isLimited(user)) return;
  if (picture) throw new HttpError(403, PICTURES_NEED_VERIFIED_EMAIL);
  const perDay = unverifiedPostsPerDay();
  if (!creating || perDay === 0) return;
  const now = new Date();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const today = await Post.countDocuments({ authorId: user.id, _id: { $gte: mongoose.Types.ObjectId.createFromTime(dayStart / 1000) } });
  if (today >= perDay) {
    throw new HttpError(429, UNVERIFIED_POSTS_LIMIT_REACHED, undefined, { 'Retry-After': String(secondsUntilNextUtcDay(now)) });
  }
}

class PostService {
  async create(input: CreatePostInput, picture: Picture, user: AuthUser) {
    await checkLimitedWriter(user, picture, true);
    const fields: WritableFields = { ...input, author: user.name, authorId: user.id };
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
  // with one, the new file replaces the old, which is then deleted. The permission check comes
  // before the upload is stored, so a refused request leaves no file behind. The author stays the
  // same when an admin edits someone else's post.
  async update(id: string, input: Omit<UpdatePostInput, '_id'>, picture: Picture, user: AuthUser) {
    const existing = await Post.findById(id);
    if (!existing) return null;
    if (!canEdit(user, existing)) throw new HttpError(403, NOT_YOURS);
    await checkLimitedWriter(user, picture, false);
    const changes: WritableFields = { ...input };
    const previousPicture = existing.picture;
    if (picture) changes.picture = await FileService.saveFile(picture);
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

  async delete(id: string, user: AuthUser) {
    const existing = await Post.findById(id);
    if (!existing) return null;
    if (!canEdit(user, existing)) throw new HttpError(403, NOT_YOURS);
    const deleted = await Post.findByIdAndDelete(id);
    if (deleted) {
      await FileService.removeFile(deleted.picture);
      await indexSafely('remove', (indexer) => indexer.removePost(id));
    }
    return deleted;
  }
}

export default new PostService();

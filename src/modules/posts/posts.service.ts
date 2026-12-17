import type { UploadedFile } from 'express-fileupload';
import Post, { type PostFields } from './post.model.ts';
import FileService from './files.service.ts';
import { normalizeTag } from './tags.ts';
import { enqueuePostIndexing, enqueuePostRemoval } from './indexQueue.ts';
import HttpError from '../../shared/http/HttpError.ts';
import type { AuthUser } from '../auth/tokens.ts';
import { isLimited, PICTURES_NEED_VERIFIED_EMAIL, UNVERIFIED_POSTS_LIMIT_REACHED, unverifiedPostsPerDay } from '../auth/access.ts';
import { secondsUntilNextUtcDay } from '../ai/usageGuard.ts';
import type { CreatePostInput, UpdatePostInput } from './posts.schemas.ts';

type Picture = UploadedFile | UploadedFile[] | undefined;

// What reaches MongoDB on a write. The body was already validated and cut down to title, content
// and tags by posts.schemas.ts; the author fields come from the logged-in user.
type WritableFields = Partial<Pick<PostFields, 'author' | 'authorId' | 'title' | 'content' | 'picture' | 'tags'>>;

// The owner, or an admin. Legacy posts without an owner: admins only.
export function canEdit(user: AuthUser, post: { authorId?: string | null }): boolean {
  return user.role === 'admin' || (Boolean(post.authorId) && post.authorId === user.id);
}

const NOT_YOURS = 'You can only change your own posts';

// The name a deleted account's posts are shown under. Posts stay on the blog, the identity does
// not (docs/DATA_OWNERSHIP.md). After this a post looks exactly like one written before logins
// existed: no owner, so only an admin may change it (canEdit above).
export const DELETED_AUTHOR = 'Deleted user';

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


// Accounts with an unconfirmed email (auth/access.ts): no pictures, a few posts a day. Checked
// before anything is stored, so a refused request leaves no file behind.
async function checkLimitedWriter(user: AuthUser, picture: Picture, creating: boolean) {
  if (!isLimited(user)) return;
  if (picture) throw new HttpError(403, PICTURES_NEED_VERIFIED_EMAIL);
  const perDay = unverifiedPostsPerDay();
  if (!creating || perDay === 0) return;
  const now = new Date();
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const today = await Post.countDocuments({ authorId: user.id, createdAt: { $gte: new Date(dayStart) } });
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
    // The job is stored before the response (indexQueue.ts), so a crash here cannot leave the
    // post saved and unindexed; the embeddings themselves run in the background.
    await enqueuePostIndexing(created.toObject());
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
  async update(id: string, input: UpdatePostInput, picture: Picture, user: AuthUser) {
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
    await enqueuePostIndexing(updated.toObject());
    return updated;
  }

  // Takes the author's name and id off every post of one user, for an account deletion, and
  // queues a reindex of each so the RAG stops citing the old name. Returns how many posts changed.
  // Safe to run again: a second run matches no post and queues nothing.
  async anonymizeAuthor(authorId: string): Promise<number> {
    const posts = await Post.find({ authorId }, { _id: 1 }).lean<{ _id: unknown }[]>();
    if (posts.length === 0) return 0;
    await Post.updateMany({ authorId }, { $set: { author: DELETED_AUTHOR }, $unset: { authorId: '' } });
    // Read back what was stored, so the chunks are built from the post as it now is.
    const updated = await Post.find({ _id: { $in: posts.map((p) => p._id) } });
    for (const post of updated) await enqueuePostIndexing(post.toObject());
    return posts.length;
  }

  async delete(id: string, user: AuthUser) {
    const existing = await Post.findById(id);
    if (!existing) return null;
    if (!canEdit(user, existing)) throw new HttpError(403, NOT_YOURS);
    const deleted = await Post.findByIdAndDelete(id);
    if (deleted) {
      await FileService.removeFile(deleted.picture);
      await enqueuePostRemoval(id);
    }
    return deleted;
  }
}

export default new PostService();

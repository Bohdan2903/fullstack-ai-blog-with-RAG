import Post from '../../posts/post.model.ts';
import type { PostView, PostsRepo } from '../types.ts';

// Read access to posts for the agent tools. Mongo in the app, in-memory in tests and the offline eval.
type PostInput = { _id: unknown; title: string; author: string; authorId?: string | null; content: string; picture?: string | null };

const plain = (p: PostInput): PostView => ({
  _id: String(p._id),
  title: p.title,
  author: p.author,
  ...(p.authorId ? { authorId: p.authorId } : {}),
  content: p.content,
  picture: p.picture,
});

export class MongoPostsRepo implements PostsRepo {
  async getById(id: string) {
    const doc = await Post.findById(id).lean();
    return doc ? plain(doc) : null;
  }

  async listByAuthor(author: string, limit = 10) {
    // Case-insensitive exact match ("anna" finds "Anna"); a collation, not a regex, so the input
    // is never interpreted as a pattern.
    const docs = await Post.find({ author })
      .collation({ locale: 'en', strength: 2 })
      .sort({ _id: -1 })
      .limit(limit)
      .lean();
    return docs.map(plain);
  }

  async listByAuthorId(authorId: string, limit = 10) {
    const docs = await Post.find({ authorId }).sort({ _id: -1 }).limit(limit).lean();
    return docs.map(plain);
  }

  async latest(limit = 10) {
    const docs = await Post.find().sort({ _id: -1 }).limit(limit).lean();
    return docs.map(plain);
  }
}

export class MemoryPostsRepo implements PostsRepo {
  posts: PostView[];

  constructor(posts: PostInput[] = []) {
    this.posts = posts.map(plain);
  }

  async getById(id: string) {
    return this.posts.find((p) => p._id === String(id)) ?? null;
  }

  async listByAuthor(author: string, limit = 10) {
    const wanted = author.toLowerCase();
    return this.posts.filter((p) => p.author.toLowerCase() === wanted).slice(0, limit);
  }

  async listByAuthorId(authorId: string, limit = 10) {
    return this.posts.filter((p) => p.authorId === authorId).slice(0, limit);
  }

  async latest(limit = 10) {
    return this.posts.slice(-limit).reverse();
  }
}

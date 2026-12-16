import Post from '../../posts/post.model.ts';

// Read access to posts for the agent tools. Mongo in the app, in-memory in tests and the offline eval.
const plain = (p) => ({
  _id: String(p._id),
  title: p.title,
  author: p.author,
  content: p.content,
  picture: p.picture,
});

export class MongoPostsRepo {
  async getById(id) {
    const doc = await Post.findById(id).lean();
    return doc ? plain(doc) : null;
  }

  async listByAuthor(author, limit = 10) {
    // Case-insensitive exact match ("anna" finds "Anna"); a collation, not a regex, so the input
    // is never interpreted as a pattern.
    const docs = await Post.find({ author })
      .collation({ locale: 'en', strength: 2 })
      .sort({ _id: -1 })
      .limit(limit)
      .lean();
    return docs.map(plain);
  }

  async latest(limit = 10) {
    const docs = await Post.find().sort({ _id: -1 }).limit(limit).lean();
    return docs.map(plain);
  }
}

export class MemoryPostsRepo {
  constructor(posts = []) {
    this.posts = posts.map(plain);
  }

  async getById(id) {
    return this.posts.find((p) => p._id === String(id)) ?? null;
  }

  async listByAuthor(author, limit = 10) {
    const wanted = author.toLowerCase();
    return this.posts.filter((p) => p.author.toLowerCase() === wanted).slice(0, limit);
  }

  async latest(limit = 10) {
    return this.posts.slice(-limit).reverse();
  }
}

// Vector store interface used by the indexer and the retriever:
//   addChunks(records)             records: { postId, title, author, chunkIndex, text, embedding }
//   deleteByPostId(postId)
//   deleteAll()
//   search(queryVector, { k, author }) -> [{ postId, title, author, chunkIndex, text, score }] best first
// Two implementations: AtlasVectorStore (production, raw $vectorSearch on the collection) and
// MemoryVectorStore (tests and the offline eval).

export class AtlasVectorStore {
  constructor({ collection, indexName }) {
    this.collection = collection;
    this.indexName = indexName;
  }

  async addChunks(records) {
    if (records.length === 0) return;
    await this.collection.insertMany(records);
  }

  async deleteByPostId(postId) {
    await this.collection.deleteMany({ postId: String(postId) });
  }

  async deleteAll() {
    await this.collection.deleteMany({});
  }

  async search(queryVector, { k = 4, author } = {}) {
    const vectorSearch = {
      index: this.indexName,
      path: 'embedding',
      queryVector,
      numCandidates: Math.max(k * 20, 100),
      limit: k,
    };
    if (author) vectorSearch.filter = { author };
    const pipeline = [
      { $vectorSearch: vectorSearch },
      {
        $project: {
          _id: 0,
          postId: 1,
          title: 1,
          author: 1,
          chunkIndex: 1,
          text: 1,
          score: { $meta: 'vectorSearchScore' },
        },
      },
    ];
    return this.collection.aggregate(pipeline).toArray();
  }
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export class MemoryVectorStore {
  constructor() {
    this.records = [];
  }

  async addChunks(records) {
    for (const r of records) this.records.push({ ...r, postId: String(r.postId) });
  }

  async deleteByPostId(postId) {
    this.records = this.records.filter((r) => r.postId !== String(postId));
  }

  async deleteAll() {
    this.records = [];
  }

  get size() {
    return this.records.length;
  }

  async search(queryVector, { k = 4, author } = {}) {
    return this.records
      .filter((r) => !author || r.author === author)
      .map((r) => ({
        postId: r.postId,
        title: r.title,
        author: r.author,
        chunkIndex: r.chunkIndex,
        text: r.text,
        score: dot(queryVector, r.embedding), // embeddings are normalized, so dot == cosine
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

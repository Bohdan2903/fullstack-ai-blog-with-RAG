import type { mongo } from 'mongoose';
import type { ChunkHit, ChunkRecord, VectorSearchOptions, VectorStore } from '../types.ts';

// The driver types bundled with mongoose (the collection comes from mongoose's connection).
type Collection = mongo.Collection<mongo.Document>;
type Document = mongo.Document;

// Two implementations of VectorStore (types.ts): AtlasVectorStore (production, raw $vectorSearch
// on the collection) and MemoryVectorStore (tests and the offline eval).

export class AtlasVectorStore implements VectorStore {
  collection: Collection;
  indexName: string;

  constructor({ collection, indexName }: { collection: Collection; indexName: string }) {
    this.collection = collection;
    this.indexName = indexName;
  }

  async addChunks(records: ChunkRecord[]) {
    if (records.length === 0) return;
    await this.collection.insertMany(records);
  }

  async deleteByPostId(postId: string) {
    await this.collection.deleteMany({ postId: String(postId) });
  }

  async deleteAll() {
    await this.collection.deleteMany({});
  }

  async search(queryVector: number[], { k = 4, authorId }: VectorSearchOptions = {}): Promise<ChunkHit[]> {
    const vectorSearch: Document = {
      index: this.indexName,
      path: 'embedding',
      queryVector,
      numCandidates: Math.max(k * 20, 100),
      limit: k,
    };
    // authorId must be a filter field of the index (scripts/create-index.ts).
    if (authorId) vectorSearch.filter = { authorId };
    const pipeline = [
      { $vectorSearch: vectorSearch },
      {
        $project: {
          _id: 0,
          postId: 1,
          title: 1,
          author: 1,
          authorId: 1,
          chunkIndex: 1,
          text: 1,
          score: { $meta: 'vectorSearchScore' },
        },
      },
    ];
    return this.collection.aggregate<ChunkHit>(pipeline).toArray();
  }
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] ?? 0) * (b[i] ?? 0);
  return s;
}

export class MemoryVectorStore implements VectorStore {
  records: ChunkRecord[] = [];

  async addChunks(records: ChunkRecord[]) {
    for (const r of records) this.records.push({ ...r, postId: String(r.postId) });
  }

  async deleteByPostId(postId: string) {
    this.records = this.records.filter((r) => r.postId !== String(postId));
  }

  async deleteAll() {
    this.records = [];
  }

  get size(): number {
    return this.records.length;
  }

  async search(queryVector: number[], { k = 4, authorId }: VectorSearchOptions = {}): Promise<ChunkHit[]> {
    return this.records
      .filter((r) => !authorId || r.authorId === authorId)
      .map((r) => ({
        postId: r.postId,
        title: r.title,
        author: r.author,
        authorId: r.authorId ?? null,
        chunkIndex: r.chunkIndex,
        text: r.text,
        score: dot(queryVector, r.embedding), // embeddings are normalized, so dot == cosine
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

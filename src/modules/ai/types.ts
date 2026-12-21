// Shared shapes of the AI module: posts as the agent sees them, vector chunks, search hits and the
// storage interfaces with their Mongo and in-memory implementations.

// A post as the agent tools and the RAG pipeline read it (plain object, string id).
export interface PostView {
  _id: string;
  title: string;
  // The display name, copied at creation: not unique, and anyone can register with any name.
  author: string;
  // The owner's user id: what identifies an author. Legacy posts have none.
  authorId?: string;
  content: string;
  picture?: string | null;
}

// Anything with these fields can be chunked: a Mongoose document, a PostView, a fixture.
export interface PostLike {
  _id: unknown;
  title?: unknown;
  author?: unknown;
  authorId?: unknown;
  content?: unknown;
}

export interface Chunk {
  postId: string;
  title: string;
  author: string;
  // Null for legacy posts without an owner. The vector index filters on it.
  authorId: string | null;
  chunkIndex: number;
  text: string;
}

export interface ChunkRecord extends Chunk {
  embedding: number[];
}

export interface ChunkHit extends Chunk {
  score: number;
}

export interface VectorSearchOptions {
  k?: number;
  // Only chunks of this user's posts. By id, not name: names are neither unique nor protected.
  authorId?: string;
}

export interface VectorStore {
  addChunks(records: ChunkRecord[]): Promise<void>;
  deleteByPostId(postId: string): Promise<void>;
  deleteAll(): Promise<void>;
  // Best first.
  search(queryVector: number[], options?: VectorSearchOptions): Promise<ChunkHit[]>;
}

// The two methods of LangChain's Embeddings the pipeline uses (fakes implement just these).
export interface EmbeddingsLike {
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

// One post in search results: its best chunk.
export interface SearchHit {
  postId: string;
  title: string;
  author: string;
  authorId: string | null;
  score: number;
  text: string;
  snippet: string;
}

export interface Retriever {
  search(query: string, options?: VectorSearchOptions): Promise<SearchHit[]>;
}

export interface Indexer {
  indexPost(post: PostLike): Promise<number>;
  removePost(postId: unknown): Promise<void>;
  reindexPost(post: PostLike): Promise<number>;
  reindexAll(posts: PostLike[]): Promise<{ posts: number; chunks: number }>;
}

export interface PostsRepo {
  getById(id: string): Promise<PostView | null>;
  listByAuthor(author: string, limit?: number): Promise<PostView[]>;
  listByAuthorId(authorId: string, limit?: number): Promise<PostView[]>;
  latest(limit?: number): Promise<PostView[]>;
}

export interface Source {
  postId: string;
  title: string;
  author: string;
}

export interface Turn {
  question: string;
  answer: string;
  sources: Source[];
  at: Date;
  // Set for a voice message: its duration. `question` is then the transcript; no audio is kept.
  voiceSeconds?: number;
}

export interface ThreadSummary {
  threadId: string;
  title: string;
  updatedAt: Date;
  turnCount: number;
}

export interface Thread {
  threadId: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  turns: Turn[];
}

// Every chat belongs to one user; a user sees only their own.
export interface ThreadsRepo {
  recordTurn(
    userId: string,
    threadId: string,
    turn: { question: string; answer: string; sources?: Source[]; voiceSeconds?: number },
  ): Promise<void>;
  list(userId: string, limit?: number): Promise<ThreadSummary[]>;
  get(userId: string, threadId: string): Promise<Thread | null>;
  delete(userId: string, threadId: string): Promise<boolean>;
  // Every chat of one user, for deleting their account. Returns how many were removed.
  deleteByUser(userId: string): Promise<number>;
  // All saved chats of all users (admin page).
  count(): Promise<number>;
}

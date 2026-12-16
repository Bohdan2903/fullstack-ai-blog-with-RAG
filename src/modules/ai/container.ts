// Injection seam. Production code gets lazy defaults; tests and the offline eval call setAiDeps().
// Nothing heavy is loaded at import time: the embedder model, the Mongo collection handles and the
// checkpointer are created on first use.
import mongoose from 'mongoose';
import type { LanguageModel } from 'ai';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import type { MongoClient } from 'mongodb';
import { createLanguageModel } from './agent/languageModel.ts';
import { createChatModel, type ChatModelFactory } from './agent/models.ts';
import { LocalEmbeddings } from './rag/embeddings.ts';
import { AtlasVectorStore } from './rag/vectorStore.ts';
import { createIndexer } from './rag/indexer.ts';
import { getConfig, CHUNK_COLLECTION } from './config.ts';
import { MongoPostsRepo } from './repos/postsRepo.ts';
import { MongoThreadsRepo } from './repos/threadsRepo.ts';
import { MongoUsageRepo, type UsageRepo } from './repos/usageRepo.ts';
import type { EmbeddingsLike, Indexer, PostsRepo, ThreadsRepo, VectorStore } from './types.ts';

export interface AiDeps {
  chatModel: ChatModelFactory;
  embeddings: EmbeddingsLike;
  vectorStore: VectorStore;
  // A value or a promise (the Mongo saver is imported lazily).
  checkpointer: BaseCheckpointSaver | Promise<BaseCheckpointSaver>;
  languageModel: LanguageModel;
  posts: PostsRepo;
  threads: ThreadsRepo;
  usage: UsageRepo;
  indexer: Indexer;
}

// Tests pass fakes for any subset.
let overrides: Partial<AiDeps> = {};
let embeddingsSingleton: LocalEmbeddings | undefined;
let vectorStoreSingleton: AtlasVectorStore | undefined;
let checkpointerSingleton: Promise<BaseCheckpointSaver> | undefined;

export function setAiDeps(deps: Partial<AiDeps> = {}): void {
  overrides = { ...deps };
}

export function resetAiDeps(): void {
  overrides = {};
}

function defaultEmbeddings() {
  embeddingsSingleton ??= new LocalEmbeddings({ model: getConfig().embeddingModel });
  return embeddingsSingleton;
}

function defaultVectorStore() {
  // Needs the mongoose connection; throws a clear error if the app is not connected yet.
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB is not connected');
  vectorStoreSingleton ??= new AtlasVectorStore({
    collection: db.collection(CHUNK_COLLECTION),
    indexName: getConfig().vectorIndex,
  });
  return vectorStoreSingleton;
}

function defaultCheckpointer() {
  if (!mongoose.connection.db) throw new Error('MongoDB is not connected');
  checkpointerSingleton ??= import('@langchain/langgraph-checkpoint-mongodb').then(
    ({ MongoDBSaver }) =>
      new MongoDBSaver({
        // mongoose bundles its own copy of the driver; the saver is typed against the top-level
        // `mongodb` package. Same client at runtime, two declarations of the class for tsc.
        client: mongoose.connection.getClient() as unknown as MongoClient,
        dbName: mongoose.connection.name,
      }),
  );
  return checkpointerSingleton;
}

// Returns a dependency set. Every property is a getter, so nothing is built unless it is read:
// a test that overrides only the indexer never touches the Mongo connection.
export function getAiDeps(): AiDeps {
  return {
    get chatModel() {
      return overrides.chatModel ?? createChatModel;
    },
    get embeddings() {
      return overrides.embeddings ?? defaultEmbeddings();
    },
    get vectorStore() {
      return overrides.vectorStore ?? defaultVectorStore();
    },
    get checkpointer() {
      return overrides.checkpointer ?? defaultCheckpointer();
    },
    get languageModel() {
      // Vercel AI SDK model for one-shot actions (summary, tags).
      return overrides.languageModel ?? createLanguageModel();
    },
    get posts() {
      return overrides.posts ?? new MongoPostsRepo();
    },
    get threads() {
      // Chat transcripts for the UI (the agent's memory is the checkpointer).
      return overrides.threads ?? new MongoThreadsRepo();
    },
    get usage() {
      // Daily count of model-calling requests (usageGuard.ts).
      return overrides.usage ?? new MongoUsageRepo();
    },
    get indexer() {
      if (overrides.indexer) return overrides.indexer;
      const cfg = getConfig();
      return createIndexer({
        vectorStore: this.vectorStore,
        embeddings: this.embeddings,
        chunkSize: cfg.chunkSize,
        chunkOverlap: cfg.chunkOverlap,
      });
    },
  };
}

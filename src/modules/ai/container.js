// Injection seam. Production code gets lazy defaults; tests and the offline eval call setAiDeps().
// Nothing heavy is loaded at import time: the embedder model, the Mongo collection handles and the
// checkpointer are created on first use.
import mongoose from 'mongoose';
import { createLanguageModel } from './agent/languageModel.js';
import { createChatModel } from './agent/models.js';
import { LocalEmbeddings } from './rag/embeddings.js';
import { AtlasVectorStore } from './rag/vectorStore.js';
import { createIndexer } from './rag/indexer.js';
import { getConfig, CHUNK_COLLECTION } from './config.js';
import { MongoPostsRepo } from './repos/postsRepo.js';
import { MongoThreadsRepo } from './repos/threadsRepo.js';
import { MongoUsageRepo } from './repos/usageRepo.ts';

// Tests pass fakes: { chatModel(opts), languageModel, embeddings, vectorStore, checkpointer, posts, threads, usage, indexer }.
// checkpointer may be a value or a promise.
let overrides = {};
let embeddingsSingleton;
let vectorStoreSingleton;
let checkpointerSingleton;

export function setAiDeps(deps = {}) {
  overrides = { ...deps };
}

export function resetAiDeps() {
  overrides = {};
}

function defaultEmbeddings() {
  embeddingsSingleton ??= new LocalEmbeddings({ model: getConfig().embeddingModel });
  return embeddingsSingleton;
}

function defaultVectorStore() {
  // Needs the mongoose connection; throws a clear error if the app is not connected yet.
  if (!mongoose.connection.db) throw new Error('MongoDB is not connected');
  vectorStoreSingleton ??= new AtlasVectorStore({
    collection: mongoose.connection.db.collection(CHUNK_COLLECTION),
    indexName: getConfig().vectorIndex,
  });
  return vectorStoreSingleton;
}

function defaultCheckpointer() {
  if (!mongoose.connection.db) throw new Error('MongoDB is not connected');
  checkpointerSingleton ??= import('@langchain/langgraph-checkpoint-mongodb').then(
    ({ MongoDBSaver }) =>
      new MongoDBSaver({ client: mongoose.connection.getClient(), dbName: mongoose.connection.name }),
  );
  return checkpointerSingleton;
}

// Returns a dependency set. Every property is a getter, so nothing is built unless it is read:
// a test that overrides only the indexer never touches the Mongo connection.
export function getAiDeps() {
  return {
    get chatModel() {
      return overrides.chatModel ?? ((opts) => createChatModel(opts));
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

import mongoose from 'mongoose';
import type { Source, Thread, ThreadSummary, ThreadsRepo, Turn } from '../types.ts';

// Chat transcripts for the UI: one document per thread with its turns (question, final answer,
// sources). The agent's own memory lives in the LangGraph checkpointer; this is a separate,
// stable read model, so the UI never depends on the checkpoint format (thinking blocks, tool calls).

const MAX_TURNS = 100;
const TITLE_LENGTH = 80;

const title = (question: string) => {
  const t = question.replace(/\s+/g, ' ').trim();
  return t.length > TITLE_LENGTH ? `${t.slice(0, TITLE_LENGTH - 1)}…` : t;
};

const SourceSchema = new mongoose.Schema({ postId: String, title: String, author: String }, { _id: false });
const TurnSchema = new mongoose.Schema(
  { question: String, answer: String, sources: [SourceSchema], at: Date },
  { _id: false },
);
const ChatThreadSchema = new mongoose.Schema(
  {
    _id: { type: String },
    title: { type: String, required: true },
    turns: [TurnSchema],
  },
  { timestamps: true, versionKey: false },
);
ChatThreadSchema.index({ updatedAt: -1 });

// A stored thread, from Mongo (lean) or from the memory map.
interface ThreadDoc {
  _id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  turns?: Partial<Turn>[];
  turnCount?: number;
}

// Reuse the model if this file is evaluated twice (watch mode).
const ChatThread =
  (mongoose.models.ChatThread as mongoose.Model<ThreadDoc> | undefined) ??
  mongoose.model<ThreadDoc>('ChatThread', ChatThreadSchema, 'chat_threads');

const summary = (doc: Omit<ThreadDoc, 'createdAt'>): ThreadSummary => ({
  threadId: doc._id,
  title: doc.title,
  updatedAt: doc.updatedAt,
  turnCount: doc.turnCount ?? doc.turns?.length ?? 0,
});

const full = (doc: ThreadDoc): Thread => ({
  threadId: doc._id,
  title: doc.title,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
  turns: (doc.turns ?? []).map(({ question = '', answer = '', sources, at = new Date(0) }) => ({
    question,
    answer,
    sources: (sources ?? []).map(({ postId, title: t, author }: Source) => ({ postId, title: t, author })),
    at,
  })),
});

export class MongoThreadsRepo implements ThreadsRepo {
  async recordTurn(threadId: string, { question, answer, sources = [] }: { question: string; answer: string; sources?: Source[] }) {
    const turn = { question, answer, sources, at: new Date() };
    await ChatThread.updateOne(
      { _id: threadId },
      {
        $setOnInsert: { title: title(question) },
        $push: { turns: { $each: [turn], $slice: -MAX_TURNS } },
      },
      { upsert: true },
    );
  }

  async list(limit = 50) {
    const docs = await ChatThread.aggregate<Omit<ThreadDoc, 'createdAt'>>([
      { $sort: { updatedAt: -1 } },
      { $limit: limit },
      { $project: { title: 1, updatedAt: 1, turnCount: { $size: '$turns' } } },
    ]);
    return docs.map(summary);
  }

  async get(threadId: string) {
    const doc = await ChatThread.findById(threadId).lean<ThreadDoc>();
    return doc ? full(doc) : null;
  }

  async delete(threadId: string) {
    const res = await ChatThread.deleteOne({ _id: threadId });
    return res.deletedCount > 0;
  }
}

// In-memory version for tests and the offline eval. Timestamps come from a counter so the order is
// deterministic even when turns are recorded in the same millisecond.
export class MemoryThreadsRepo implements ThreadsRepo {
  threads = new Map<string, ThreadDoc & { turns: Turn[] }>();
  clock = 0;

  now(): Date {
    this.clock += 1;
    return new Date(Date.UTC(2026, 0, 1) + this.clock);
  }

  async recordTurn(threadId: string, { question, answer, sources = [] }: { question: string; answer: string; sources?: Source[] }) {
    const at = this.now();
    const doc = this.threads.get(threadId) ?? { _id: threadId, title: title(question), createdAt: at, updatedAt: at, turns: [] };
    doc.turns = [...doc.turns, { question, answer, sources, at }].slice(-MAX_TURNS);
    doc.updatedAt = at;
    this.threads.set(threadId, doc);
  }

  async list(limit = 50) {
    return [...this.threads.values()]
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, limit)
      .map(summary);
  }

  async get(threadId: string) {
    const doc = this.threads.get(threadId);
    return doc ? full(doc) : null;
  }

  async delete(threadId: string) {
    return this.threads.delete(threadId);
  }
}

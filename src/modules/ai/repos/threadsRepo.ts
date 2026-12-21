import mongoose from 'mongoose';
import type { Source, Thread, ThreadSummary, ThreadsRepo, Turn } from '../types.ts';

// Chat transcripts for the UI: one document per thread with its turns (question, final answer,
// sources). The agent's own memory lives in the LangGraph checkpointer; this is a separate,
// stable read model, so the UI never depends on the checkpoint format (thinking blocks, tool calls).
// Every thread belongs to one user. Thread ids come from the client, so the document key is
// "<userId>:<threadId>": two users can never write into, read or delete each other's thread.
// Transcripts saved before logins existed have no owner and are no longer listed.

const MAX_TURNS = 100;
const TITLE_LENGTH = 80;

const title = (question: string) => {
  const t = question.replace(/\s+/g, ' ').trim();
  return t.length > TITLE_LENGTH ? `${t.slice(0, TITLE_LENGTH - 1)}…` : t;
};

const SourceSchema = new mongoose.Schema({ postId: String, title: String, author: String }, { _id: false });
const TurnSchema = new mongoose.Schema(
  { question: String, answer: String, sources: [SourceSchema], at: Date, voiceSeconds: Number },
  { _id: false },
);
const ChatThreadSchema = new mongoose.Schema(
  {
    _id: { type: String },
    userId: { type: String, required: true },
    threadId: { type: String, required: true },
    title: { type: String, required: true },
    turns: [TurnSchema],
  },
  { timestamps: true, versionKey: false },
);
ChatThreadSchema.index({ userId: 1, updatedAt: -1 });

// A stored thread, from Mongo (lean) or from the memory map.
interface ThreadDoc {
  _id: string;
  userId: string;
  threadId: string;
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

const key = (userId: string, threadId: string) => `${userId}:${threadId}`;

const summary = (doc: Omit<ThreadDoc, 'createdAt'>): ThreadSummary => ({
  threadId: doc.threadId,
  title: doc.title,
  updatedAt: doc.updatedAt,
  turnCount: doc.turnCount ?? doc.turns?.length ?? 0,
});

const full = (doc: ThreadDoc): Thread => ({
  threadId: doc.threadId,
  title: doc.title,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
  turns: (doc.turns ?? []).map(({ question = '', answer = '', sources, at = new Date(0), voiceSeconds }) => ({
    question,
    answer,
    sources: (sources ?? []).map(({ postId, title: t, author }: Source) => ({ postId, title: t, author })),
    at,
    ...(voiceSeconds ? { voiceSeconds } : {}),
  })),
});

type NewTurn = { question: string; answer: string; sources?: Source[]; voiceSeconds?: number };

export class MongoThreadsRepo implements ThreadsRepo {
  async recordTurn(userId: string, threadId: string, { question, answer, sources = [], voiceSeconds }: NewTurn) {
    const turn = { question, answer, sources, at: new Date(), ...(voiceSeconds ? { voiceSeconds } : {}) };
    await ChatThread.updateOne(
      { _id: key(userId, threadId) },
      {
        $setOnInsert: { userId, threadId, title: title(question) },
        $push: { turns: { $each: [turn], $slice: -MAX_TURNS } },
      },
      { upsert: true },
    );
  }

  async list(userId: string, limit = 50) {
    const docs = await ChatThread.aggregate<Omit<ThreadDoc, 'createdAt'>>([
      { $match: { userId } },
      { $sort: { updatedAt: -1 } },
      { $limit: limit },
      { $project: { userId: 1, threadId: 1, title: 1, updatedAt: 1, turnCount: { $size: '$turns' } } },
    ]);
    return docs.map(summary);
  }

  async get(userId: string, threadId: string) {
    const doc = await ChatThread.findById(key(userId, threadId)).lean<ThreadDoc>();
    return doc ? full(doc) : null;
  }

  async delete(userId: string, threadId: string) {
    const res = await ChatThread.deleteOne({ _id: key(userId, threadId) });
    return res.deletedCount > 0;
  }

  async deleteByUser(userId: string) {
    const res = await ChatThread.deleteMany({ userId });
    return res.deletedCount;
  }

  // Chats with an owner; transcripts from before logins are not counted.
  async count() {
    return ChatThread.countDocuments({ userId: { $exists: true } });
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

  async recordTurn(userId: string, threadId: string, { question, answer, sources = [], voiceSeconds }: NewTurn) {
    const at = this.now();
    const id = key(userId, threadId);
    const doc = this.threads.get(id) ?? { _id: id, userId, threadId, title: title(question), createdAt: at, updatedAt: at, turns: [] };
    doc.turns = [...doc.turns, { question, answer, sources, at, ...(voiceSeconds ? { voiceSeconds } : {}) }].slice(-MAX_TURNS);
    doc.updatedAt = at;
    this.threads.set(id, doc);
  }

  async list(userId: string, limit = 50) {
    return [...this.threads.values()]
      .filter((t) => t.userId === userId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, limit)
      .map(summary);
  }

  async get(userId: string, threadId: string) {
    const doc = this.threads.get(key(userId, threadId));
    return doc ? full(doc) : null;
  }

  async delete(userId: string, threadId: string) {
    return this.threads.delete(key(userId, threadId));
  }

  async deleteByUser(userId: string) {
    let removed = 0;
    for (const [id, doc] of this.threads) {
      if (doc.userId === userId && this.threads.delete(id)) removed += 1;
    }
    return removed;
  }

  async count() {
    return this.threads.size;
  }
}

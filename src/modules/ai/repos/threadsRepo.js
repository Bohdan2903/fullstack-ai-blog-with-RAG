import mongoose from 'mongoose';

// Chat transcripts for the UI: one document per thread with its turns (question, final answer,
// sources). The agent's own memory lives in the LangGraph checkpointer; this is a separate,
// stable read model, so the UI never depends on the checkpoint format (thinking blocks, tool calls).
//   recordTurn(threadId, { question, answer, sources })
//   list(limit) -> [{ threadId, title, updatedAt, turnCount }]  newest first
//   get(threadId) -> { threadId, title, createdAt, updatedAt, turns } | null
//   delete(threadId) -> true if it existed

const MAX_TURNS = 100;
const TITLE_LENGTH = 80;

const title = (question) => {
  const t = question.replace(/\s+/g, ' ').trim();
  return t.length > TITLE_LENGTH ? `${t.slice(0, TITLE_LENGTH - 1)}…` : t;
};

const SourceSchema = new mongoose.Schema(
  { postId: String, title: String, author: String },
  { _id: false },
);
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

const ChatThread = mongoose.models.ChatThread || mongoose.model('ChatThread', ChatThreadSchema, 'chat_threads');

const summary = (doc) => ({
  threadId: doc._id,
  title: doc.title,
  updatedAt: doc.updatedAt,
  turnCount: doc.turnCount ?? doc.turns?.length ?? 0,
});

const full = (doc) => ({
  threadId: doc._id,
  title: doc.title,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
  turns: (doc.turns ?? []).map(({ question, answer, sources, at }) => ({
    question,
    answer,
    sources: (sources ?? []).map(({ postId, title: t, author }) => ({ postId, title: t, author })),
    at,
  })),
});

export class MongoThreadsRepo {
  async recordTurn(threadId, { question, answer, sources = [] }) {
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
    const docs = await ChatThread.aggregate([
      { $sort: { updatedAt: -1 } },
      { $limit: limit },
      { $project: { title: 1, updatedAt: 1, turnCount: { $size: '$turns' } } },
    ]);
    return docs.map(summary);
  }

  async get(threadId) {
    const doc = await ChatThread.findById(threadId).lean();
    return doc ? full(doc) : null;
  }

  async delete(threadId) {
    const res = await ChatThread.deleteOne({ _id: threadId });
    return res.deletedCount > 0;
  }
}

// In-memory version for tests and the offline eval. Timestamps come from a counter so the order is
// deterministic even when turns are recorded in the same millisecond.
export class MemoryThreadsRepo {
  constructor() {
    this.threads = new Map();
    this.clock = 0;
  }

  now() {
    this.clock += 1;
    return new Date(Date.UTC(2026, 0, 1) + this.clock);
  }

  async recordTurn(threadId, { question, answer, sources = [] }) {
    const at = this.now();
    const existing = this.threads.get(threadId);
    const doc = existing ?? { _id: threadId, title: title(question), createdAt: at, turns: [] };
    doc.turns = [...doc.turns, { question, answer, sources, at }].slice(-MAX_TURNS);
    doc.updatedAt = at;
    this.threads.set(threadId, doc);
  }

  async list(limit = 50) {
    return [...this.threads.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map(summary);
  }

  async get(threadId) {
    const doc = this.threads.get(threadId);
    return doc ? full(doc) : null;
  }

  async delete(threadId) {
    return this.threads.delete(threadId);
  }
}

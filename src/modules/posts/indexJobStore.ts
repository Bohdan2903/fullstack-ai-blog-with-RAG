import mongoose from 'mongoose';
import type { PostLike } from '../ai/types.ts';

// The queue behind indexQueue.ts. In production the jobs live in MongoDB, so a job written before
// the response survives a crash or a deploy; tests and a server without MongoDB use memory.
// The job id is the post id: one job per post, so repeated edits of the same post collapse into
// one run instead of queueing a run for each.

// What the RAG index has to do for one post. Both actions replace the post's chunks rather than
// adding to them, so running a job a second time leaves exactly the same index behind.
export type IndexAction = 'upsert' | 'remove';

// The post as it was when the job was written. Indexing uses this snapshot instead of reading the
// post again, so the index matches the content the request stored even when the job runs after a
// restart. Only the fields chunkPost() reads are kept, so a job stays small.
export interface JobPost {
  _id: string;
  title: string;
  author: string;
  authorId: string | null;
  content: string;
}

export interface NewIndexJob {
  postId: string;
  action: IndexAction;
  // Set for 'upsert', absent for 'remove' (there is nothing left to index).
  post?: JobPost;
}

export interface ClaimedIndexJob extends NewIndexJob {
  // This run included: 1 on the first attempt.
  attempts: number;
}

export interface IndexJobStore {
  // Writes the job for `postId`, replacing whatever was queued for it. A job that is running right
  // now keeps its claim and is marked to run again afterwards with the state given here.
  enqueue(job: NewIndexJob): Promise<void>;
  // Takes the next job that is due and marks it running. A job still marked running since before
  // `staleBefore` belongs to a worker that died, and is taken over.
  claim(now: Date, staleBefore: Date): Promise<ClaimedIndexJob | null>;
  // The job ran without throwing. True when it is done and gone; false when a change arrived while
  // it ran, in which case the store queued it again and the worker must run it once more.
  finish(postId: string): Promise<boolean>;
  // The job threw: run it again after `runAfter`.
  retryLater(postId: string, runAfter: Date, error: string): Promise<void>;
  // The job used up its attempts. The job is kept, out of the queue, so an operator can see why.
  giveUp(postId: string, error: string): Promise<void>;
  // Jobs waiting or running. Jobs that gave up are not counted: nothing will run them.
  size(): Promise<number>;
  // Puts jobs left marked running by a process that died back into the queue. Called at start-up,
  // where this process is the only worker and nothing of its own can be running yet.
  releaseRunning(): Promise<number>;
}

// Copies the fields the indexer needs out of a post document.
export function toJobPost(post: PostLike): JobPost {
  return {
    _id: String(post._id),
    title: String(post.title ?? ''),
    author: String(post.author ?? ''),
    authorId: post.authorId ? String(post.authorId) : null,
    content: String(post.content ?? ''),
  };
}

type JobStatus = 'pending' | 'running' | 'failed';

interface StoredJob extends ClaimedIndexJob {
  status: JobStatus;
  runAfter: Date;
  startedAt?: Date;
  // A change arrived while the job was running: the worker runs it again when it is done.
  dirty: boolean;
  lastError?: string;
}

export class MemoryIndexJobStore implements IndexJobStore {
  private jobs = new Map<string, StoredJob>();

  async enqueue({ postId, action, post }: NewIndexJob) {
    const current = this.jobs.get(postId);
    const isRunning = current?.status === 'running';
    this.jobs.set(postId, {
      postId,
      action,
      post,
      status: isRunning ? 'running' : 'pending',
      dirty: isRunning,
      // A new change deserves a fresh set of attempts; a running job keeps the count of its run.
      attempts: isRunning ? current.attempts : 0,
      runAfter: new Date(),
      startedAt: current?.startedAt,
    });
  }

  async claim(now: Date, staleBefore: Date) {
    for (const job of this.jobs.values()) {
      const isDue = job.status === 'pending' && job.runAfter <= now;
      const isStale = job.status === 'running' && job.startedAt !== undefined && job.startedAt <= staleBefore;
      if (!isDue && !isStale) continue;
      job.status = 'running';
      job.startedAt = now;
      job.dirty = false;
      job.attempts += 1;
      return { postId: job.postId, action: job.action, post: job.post, attempts: job.attempts };
    }
    return null;
  }

  async finish(postId: string) {
    const job = this.jobs.get(postId);
    if (!job) return true;
    if (!job.dirty) {
      this.jobs.delete(postId);
      return true;
    }
    job.status = 'pending';
    job.dirty = false;
    job.attempts = 0;
    job.runAfter = new Date();
    return false;
  }

  async retryLater(postId: string, runAfter: Date, error: string) {
    const job = this.jobs.get(postId);
    if (!job) return;
    job.status = 'pending';
    job.runAfter = runAfter;
    job.lastError = error;
  }

  async giveUp(postId: string, error: string) {
    const job = this.jobs.get(postId);
    if (!job) return;
    job.status = 'failed';
    job.lastError = error;
  }

  async size() {
    let count = 0;
    for (const job of this.jobs.values()) if (job.status !== 'failed') count += 1;
    return count;
  }

  async releaseRunning() {
    let released = 0;
    for (const job of this.jobs.values()) {
      if (job.status !== 'running') continue;
      job.status = 'pending';
      job.runAfter = new Date();
      released += 1;
    }
    return released;
  }

  // Tests start every case with an empty queue.
  clear() {
    this.jobs.clear();
  }
}

const COLLECTION = 'index_jobs';
// A job that gave up is kept this long, then removed by the TTL index below.
const FAILED_RETENTION_SECONDS = 7 * 24 * 60 * 60;

interface IndexJobDoc {
  // The post id: one job per post.
  _id: string;
  action: IndexAction;
  post?: JobPost | null;
  status: JobStatus;
  attempts: number;
  runAfter: Date;
  startedAt?: Date;
  dirty: boolean;
  lastError?: string;
  // Only on a job that gave up; drives the TTL index.
  failedAt?: Date;
  updatedAt: Date;
}

export class MongoIndexJobStore implements IndexJobStore {
  private collection() {
    const db = mongoose.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    return db.collection<IndexJobDoc>(COLLECTION);
  }

  async ensureIndexes() {
    await this.collection().createIndex({ status: 1, runAfter: 1 });
    await this.collection().createIndex({ failedAt: 1 }, { expireAfterSeconds: FAILED_RETENTION_SECONDS });
  }

  // An update pipeline, so "keep the claim of a running job, but mark it dirty" is one atomic
  // write: a plain $set cannot read the document's own status.
  async enqueue({ postId, action, post }: NewIndexJob) {
    const now = new Date();
    const isRunning = { $eq: [{ $ifNull: ['$status', 'pending'] }, 'running'] };
    await this.collection().updateOne(
      { _id: postId },
      [
        {
          $set: {
            action,
            post: post ?? null,
            updatedAt: now,
            runAfter: now,
            status: { $cond: [isRunning, 'running', 'pending'] },
            dirty: isRunning,
            attempts: { $cond: [isRunning, '$attempts', 0] },
          },
        },
      ],
      { upsert: true },
    );
  }

  async claim(now: Date, staleBefore: Date) {
    const doc = await this.collection().findOneAndUpdate(
      {
        $or: [
          { status: 'pending', runAfter: { $lte: now } },
          { status: 'running', startedAt: { $lte: staleBefore } },
        ],
      },
      { $set: { status: 'running', startedAt: now, dirty: false }, $inc: { attempts: 1 } },
      { sort: { runAfter: 1 }, returnDocument: 'after' },
    );
    if (!doc) return null;
    return { postId: doc._id, action: doc.action, post: doc.post ?? undefined, attempts: doc.attempts };
  }

  async finish(postId: string) {
    const removed = await this.collection().deleteOne({ _id: postId, dirty: false });
    if (removed.deletedCount > 0) return true;
    await this.collection().updateOne(
      { _id: postId },
      { $set: { status: 'pending', dirty: false, attempts: 0, runAfter: new Date(), updatedAt: new Date() } },
    );
    return false;
  }

  async retryLater(postId: string, runAfter: Date, error: string) {
    await this.collection().updateOne(
      { _id: postId },
      { $set: { status: 'pending', runAfter, lastError: error, updatedAt: new Date() } },
    );
  }

  async giveUp(postId: string, error: string) {
    const now = new Date();
    await this.collection().updateOne(
      { _id: postId },
      { $set: { status: 'failed', lastError: error, failedAt: now, updatedAt: now } },
    );
  }

  async size() {
    return this.collection().countDocuments({ status: { $in: ['pending', 'running'] } });
  }

  async releaseRunning() {
    const result = await this.collection().updateMany(
      { status: 'running' },
      { $set: { status: 'pending', runAfter: new Date(), updatedAt: new Date() } },
    );
    return result.modifiedCount;
  }
}

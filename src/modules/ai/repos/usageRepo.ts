import mongoose from 'mongoose';

// Daily counter of model-calling requests, shared by every process and kept across restarts and
// deploys (an in-memory counter would start from zero on each deploy).
export interface UsageRepo {
  // Counts one request for `day` if fewer than `limit` were counted. False when the limit is reached.
  tryConsume(day: string, limit: number): Promise<boolean>;
  // For the admin page: the counts of these keys (missing keys are 0).
  countsOf(keys: string[]): Promise<Record<string, number>>;
  // The largest counts among the keys starting with `prefix` (per-user keys of a day).
  top(prefix: string, limit: number): Promise<{ key: string; count: number }[]>;
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const COLLECTION = 'ai_usage';
const DUPLICATE_KEY = 11000;

// One document per UTC day: { _id: '2026-12-16', count }. The increment is a single atomic
// findOneAndUpdate, so concurrent requests can never push the count past the limit:
//   - below the limit: the filter matches and count goes up by one;
//   - no document yet: the upsert creates it with count 1;
//   - at the limit: the filter does not match, the upsert tries to insert the same _id and fails
//     with a duplicate key error, which means "limit reached".
export class MongoUsageRepo implements UsageRepo {
  async tryConsume(day: string, limit: number): Promise<boolean> {
    const db = mongoose.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    try {
      await db
        .collection<{ _id: string; count: number }>(COLLECTION)
        .findOneAndUpdate({ _id: day, count: { $lt: limit } }, { $inc: { count: 1 } }, { upsert: true });
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === DUPLICATE_KEY) return false;
      throw err;
    }
  }

  private collection() {
    const db = mongoose.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    return db.collection<{ _id: string; count: number }>(COLLECTION);
  }

  async countsOf(keys: string[]) {
    const docs = await this.collection().find({ _id: { $in: keys } }).toArray();
    return Object.fromEntries(keys.map((k) => [k, docs.find((d) => d._id === k)?.count ?? 0]));
  }

  async top(prefix: string, limit: number) {
    const docs = await this.collection()
      .find({ _id: { $regex: `^${escapeRegex(prefix)}` } })
      .sort({ count: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => ({ key: d._id, count: d.count }));
  }
}

// Tests and the offline eval.
export class MemoryUsageRepo implements UsageRepo {
  readonly counts = new Map<string, number>();

  async tryConsume(day: string, limit: number): Promise<boolean> {
    const count = this.counts.get(day) ?? 0;
    if (count >= limit) return false;
    this.counts.set(day, count + 1);
    return true;
  }

  async countsOf(keys: string[]) {
    return Object.fromEntries(keys.map((k) => [k, this.counts.get(k) ?? 0]));
  }

  async top(prefix: string, limit: number) {
    return [...this.counts]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, limit);
  }
}

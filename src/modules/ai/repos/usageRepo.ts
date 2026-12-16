import mongoose from 'mongoose';

// Daily counter of model-calling requests, shared by every process and kept across restarts and
// deploys (an in-memory counter would start from zero on each deploy).
export interface UsageRepo {
  // Counts one request for `day` if fewer than `limit` were counted. False when the limit is reached.
  tryConsume(day: string, limit: number): Promise<boolean>;
}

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
}

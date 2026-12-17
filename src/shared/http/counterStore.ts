import mongoose from 'mongoose';

// Fixed-window counters for the rate limits (rateLimit.ts), the per-account login limit and the
// daily mail cap. In production they live in MongoDB, so they survive deploys and restarts; tests
// and a server without MongoDB use memory. Windows are aligned to the clock (a one-minute window
// starts on the minute), so every store agrees on them.
export interface CounterStore {
  // Counts one hit of `key` in its current window: the count after this hit.
  hit(key: string, windowMs: number): Promise<{ count: number; resetAt: number }>;
}

const windowOf = (windowMs: number, now = Date.now()) => {
  const start = Math.floor(now / windowMs) * windowMs;
  return { start, resetAt: start + windowMs };
};

// When the window a hit lands in ends. Every store agrees on this, so a caller can work it out
// without having counted anything (rateLimit.ts uses it for Retry-After).
export const windowResetAt = (windowMs: number, now = Date.now()): number => windowOf(windowMs, now).resetAt;

export class MemoryCounterStore implements CounterStore {
  private counts = new Map<string, { count: number; resetAt: number }>();

  async hit(key: string, windowMs: number) {
    const now = Date.now();
    const { start, resetAt } = windowOf(windowMs, now);
    if (this.counts.size > 10_000) {
      for (const [k, w] of this.counts) if (w.resetAt <= now) this.counts.delete(k);
    }
    const id = `${key}:${start}`;
    const w = this.counts.get(id) ?? { count: 0, resetAt };
    w.count += 1;
    this.counts.set(id, w);
    return { count: w.count, resetAt };
  }

  clear() {
    this.counts.clear();
  }
}

const COLLECTION = 'rate_limits';
type CounterDoc = { _id: string; count: number; expiresAt: Date };

// One document per key and window: an atomic $inc with upsert. A TTL index removes a window's
// document once it has ended.
export class MongoCounterStore implements CounterStore {
  private collection() {
    const db = mongoose.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    return db.collection<CounterDoc>(COLLECTION);
  }

  async ensureIndexes() {
    await this.collection().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  }

  async hit(key: string, windowMs: number) {
    const { start, resetAt } = windowOf(windowMs);
    const update = () =>
      this.collection().findOneAndUpdate(
        { _id: `${key}:${start}` },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(resetAt) } },
        { upsert: true, returnDocument: 'after' },
      );
    let doc;
    try {
      doc = await update();
    } catch (err) {
      // Two first hits at once: one upsert wins, the other retries as an update.
      if ((err as { code?: number }).code !== 11000) throw err;
      doc = await update();
    }
    return { count: doc?.count ?? 1, resetAt };
  }
}

const memory = new MemoryCounterStore();
let store: CounterStore = memory;

// index.ts installs the MongoDB store once connected.
export function setCounterStore(next: CounterStore | undefined): void {
  store = next ?? memory;
}

// A broken store must not lock everyone out: the hit is allowed (count 0) and the error logged.
export async function countHit(key: string, windowMs: number): Promise<{ count: number; resetAt: number }> {
  try {
    return await store.hit(key, windowMs);
  } catch (err) {
    console.error(`[limits] counter store failed, request allowed: ${(err as Error).message}`);
    return { count: 0, resetAt: Date.now() + windowMs };
  }
}

// Tests start every case with empty counters.
export function resetCounters(): void {
  memory.clear();
}

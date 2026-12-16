import type { RequestHandler } from 'express';
import { countHit, resetCounters } from './counterStore.ts';

// Fixed one-minute window per client IP, counted in the shared counter store (counterStore.ts:
// MongoDB in production, so a deploy does not reset it). Each limiter has its own name and
// windows; the limit is read on every request (env can change in tests), 0 turns it off.
// Behind a reverse proxy, set Express's "trust proxy" so req.ip is the client, not the proxy.
const WINDOW_MS = 60_000;

export interface RateLimitOptions {
  // Part of the counter key, unique per limiter.
  name: string;
  limit: () => number;
  message: string;
}

export function createRateLimit({ name, limit, message }: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    const max = limit();
    if (max === 0) return next();
    const { count, resetAt } = await countHit(`ip:${name}:${req.ip ?? 'unknown'}`, WINDOW_MS);
    if (count > max) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
      res.status(429).json({ message });
      return;
    }
    next();
  };
}

// Tests start every case with empty windows.
export function resetRateLimits(): void {
  resetCounters();
}

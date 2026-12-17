import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { Store } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { countHit, resetCounters, windowResetAt } from './counterStore.ts';

// Fixed one-minute window per client IP. The counting still happens in the project's shared counter
// store (counterStore.ts: MongoDB in production, so a deploy does not reset a window, memory in
// tests); express-rate-limit only drives it. Each limiter has its own name and its own budget; the
// limit is read on every request, because the tests change the environment between cases, and 0
// turns the limiter off. Behind a reverse proxy, set Express's "trust proxy" so req.ip is the
// client and not the proxy.
//
// The middleware comes from express-rate-limit rather than being hand-rolled: it is the limiter
// CodeQL's "Missing rate limiting" query recognises, so every route guarded here is visibly
// rate-limited to the scanner instead of raising an alert that can only be dismissed.
const WINDOW_MS = 60_000;

export interface RateLimitOptions {
  // Part of the counter key, unique per limiter.
  name: string;
  limit: () => number;
  message: string;
}

// A store per limiter, not one shared object: express-rate-limit expects to own its store, and a
// shared one makes its "same store used twice" check fire even though the keys below never collide.
function counterBackedStore(): Store {
  return {
    // countHit aligns the window to the clock and never rejects: a store that is down logs and
    // reports 0, which lets the request through rather than locking everyone out.
    async increment(key: string) {
      const { count, resetAt } = await countHit(key, WINDOW_MS);
      return { totalHits: count, resetTime: new Date(resetAt) };
    },
    // Only called with skipFailedRequests / skipSuccessfulRequests, which this project does not
    // set. A fixed window shared between processes cannot be decremented anyway.
    decrement() {},
    resetKey() {},
    // The counts live in MongoDB in production, so they are not local to this process.
    localKeys: false,
  };
}

export function createRateLimit({ name, limit, message }: RateLimitOptions): RequestHandler {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit: () => limit(),
    // express-rate-limit would read a limit of 0 as "allow nothing"; here it means "off".
    skip: () => limit() === 0,
    store: counterBackedStore(),
    // The limiter's name keeps its budget separate from the others. ipKeyGenerator folds an IPv6
    // address into its subnet, so one client cannot get a fresh budget per address it owns.
    keyGenerator: (req) => `ip:${name}:${req.ip ? ipKeyGenerator(req.ip) : 'unknown'}`,
    // Every error in this app is { message } (shared/http/errorHandler.ts), and Retry-After says
    // when the window ends. That time comes from the window itself rather than req.rateLimit: the
    // library augments Express's Request type globally, and the augmentation does not reach the
    // Express 5 types this project uses.
    handler: (_req, res) => {
      const resetAt = windowResetAt(WINDOW_MS);
      res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
      res.status(429).json({ message });
    },
    standardHeaders: false,
    legacyHeaders: false,
  });
}

// Tests start every case with empty windows.
export function resetRateLimits(): void {
  resetCounters();
}

import type { RequestHandler } from 'express';

// Fixed one-minute window per client IP, in memory (one process). Each limiter has its own windows;
// the limit is read on every request (env can change in tests), 0 turns it off.
// Behind a reverse proxy, set Express's "trust proxy" so req.ip is the client, not the proxy.
const WINDOW_MS = 60_000;
const allWindows: Map<string, { count: number; resetAt: number }>[] = [];

export interface RateLimitOptions {
  limit: () => number;
  message: string;
}

export function createRateLimit({ limit, message }: RateLimitOptions): RequestHandler {
  const windows = new Map<string, { count: number; resetAt: number }>();
  allWindows.push(windows);
  return (req, res, next) => {
    const max = limit();
    if (max === 0) return next();
    const now = Date.now();
    if (windows.size > 10_000) {
      for (const [key, w] of windows) if (w.resetAt <= now) windows.delete(key);
    }
    const key = req.ip ?? 'unknown';
    let w = windows.get(key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + WINDOW_MS };
      windows.set(key, w);
    }
    w.count += 1;
    if (w.count > max) {
      res.set('Retry-After', String(Math.ceil((w.resetAt - now) / 1000)));
      res.status(429).json({ message });
      return;
    }
    next();
  };
}

// Tests start every case with empty windows.
export function resetRateLimits(): void {
  for (const windows of allWindows) windows.clear();
}

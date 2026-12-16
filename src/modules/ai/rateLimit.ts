import type { RequestHandler } from 'express';
import { getConfig } from './config.ts';

// Fixed one-minute window per client IP, in memory (one process). Guards the routes that call a
// paid model; the limit is read from AI_RATE_LIMIT_PER_MINUTE on every request, 0 turns it off.
// Behind a reverse proxy, set Express's "trust proxy" so req.ip is the client, not the proxy.
const WINDOW_MS = 60_000;
const windows = new Map<string, { count: number; resetAt: number }>();

export function resetRateLimits(): void {
  windows.clear();
}

function sweep(now: number) {
  for (const [key, w] of windows) if (w.resetAt <= now) windows.delete(key);
}

export const aiRateLimit: RequestHandler = (req, res, next) => {
  const limit = getConfig().rateLimitPerMinute;
  if (limit === 0) return next();
  const now = Date.now();
  if (windows.size > 10_000) sweep(now);
  const key = req.ip ?? 'unknown';
  let w = windows.get(key);
  if (!w || w.resetAt <= now) {
    w = { count: 0, resetAt: now + WINDOW_MS };
    windows.set(key, w);
  }
  w.count += 1;
  if (w.count > limit) {
    res.set('Retry-After', String(Math.ceil((w.resetAt - now) / 1000)));
    res.status(429).json({ message: 'Too many AI requests. Wait a minute and try again.' });
    return;
  }
  next();
};

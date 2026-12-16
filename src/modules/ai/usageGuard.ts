import type { NextFunction, Request, Response } from 'express';
import { getConfig } from './config.ts';
import { getAiDeps } from './container.js';
import { RATE_LIMIT } from './errors.ts';

// Spending guards for the routes that call a model (ask, chat, summary, tags). Search uses local
// embeddings only and is never guarded. Order in ai.routes.js:
//   aiEnabledGuard -> API key check -> providerCooldownGuard -> per-IP rate limit -> dailyLimitGuard
// The daily counter is last, so a request refused by an earlier guard is not counted.

export const AI_PAUSED = 'AI features are paused on this demo. Posts and search still work.';
export const DAILY_LIMIT_REACHED =
  "Today's AI request limit for this demo is used up. Try again tomorrow; posts and search still work.";
export const PROVIDER_QUOTA: string = RATE_LIMIT;

// ---- Kill switch: AI_ENABLED=false ----

export function aiEnabledGuard(req: Request, res: Response, next: NextFunction) {
  if (!getConfig().aiEnabled) {
    res.status(503).json({ message: AI_PAUSED });
    return;
  }
  next();
}

// ---- Provider cooldown: after a 429 from the provider, stop asking for a while ----

let cooldownUntil = 0;

// Called wherever a provider error is classified (ai.service.js, agent/stream.js).
export function noteProviderStatus(status: number) {
  if (status !== 429) return;
  const seconds = getConfig().quotaCooldownSeconds;
  if (seconds > 0) cooldownUntil = Math.max(cooldownUntil, Date.now() + seconds * 1000);
}

export function providerCooldownGuard(req: Request, res: Response, next: NextFunction) {
  const waitMs = cooldownUntil - Date.now();
  if (waitMs > 0) {
    res.set('Retry-After', String(Math.ceil(waitMs / 1000)));
    res.status(429).json({ message: PROVIDER_QUOTA });
    return;
  }
  next();
}

// ---- Daily limit for the whole app (AI_DAILY_LIMIT), counted in MongoDB ----

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

function secondsUntilNextUtcDay(now: Date) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.ceil((next - now.getTime()) / 1000);
}

export async function dailyLimitGuard(req: Request, res: Response, next: NextFunction) {
  const limit = getConfig().dailyLimit;
  if (limit === 0) {
    next();
    return;
  }
  const now = new Date();
  // Counted at admission, before the model call: a request that later fails at the provider has
  // still used provider quota.
  const allowed = await getAiDeps().usage.tryConsume(utcDay(now), limit);
  if (!allowed) {
    res.set('Retry-After', String(secondsUntilNextUtcDay(now)));
    res.status(429).json({ message: DAILY_LIMIT_REACHED });
    return;
  }
  next();
}

// Tests start every case without an open cooldown.
export function resetUsageGuards() {
  cooldownUntil = 0;
}

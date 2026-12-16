import type { NextFunction, Request, Response } from 'express';
import { getConfig } from './config.ts';
import { getAiDeps } from './container.ts';
import { RATE_LIMIT } from './errors.ts';

// Spending guards for the routes that call a model (ask, chat, summary, tags). Search uses local
// embeddings only and is never guarded. Order in ai.routes.ts:
//   aiEnabledGuard -> API key check -> providerCooldownGuard -> per-IP rate limit -> dailyLimitGuard
// The daily counter is last, so a request refused by an earlier guard is not counted.

export const AI_PAUSED = 'AI features are paused on this demo. Posts and search still work.';
export const USER_DAILY_LIMIT_REACHED =
  "You have used today's AI requests for your account. Try again tomorrow; posts and search still work.";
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

// Called wherever a provider error is classified (ai.service.ts, agent/stream.ts).
export function noteProviderStatus(status: number) {
  if (status !== 429) return;
  const seconds = getConfig().quotaCooldownSeconds;
  if (seconds > 0) cooldownUntil = Math.max(cooldownUntil, Date.now() + seconds * 1000);
}

// Seconds left of the pause after a provider 429 (0 = none). For the admin page.
export const cooldownSecondsLeft = () => Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));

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

export const utcDay = (now: Date) => now.toISOString().slice(0, 10);

// The usage key of one user's model requests on a day (the app-wide key is the day itself).
export const userUsageKey = (day: string, userId: string) => `${day}:user:${userId}`;

function secondsUntilNextUtcDay(now: Date) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.ceil((next - now.getTime()) / 1000);
}

// The user's daily limit first, then the app-wide one. Both are counted at admission, before the
// model call: a request that later fails at the provider has still used provider quota. A request
// the app-wide limit refuses has still used one of the user's requests.
export async function dailyLimitGuard(req: Request, res: Response, next: NextFunction) {
  const { dailyLimit, userDailyLimit } = getConfig();
  const now = new Date();
  const day = utcDay(now);
  const usage = getAiDeps().usage;
  const refuse = (message: string) => {
    res.set('Retry-After', String(secondsUntilNextUtcDay(now)));
    res.status(429).json({ message });
  };
  if (userDailyLimit > 0 && req.user && !(await usage.tryConsume(userUsageKey(day, req.user.id), userDailyLimit))) {
    refuse(USER_DAILY_LIMIT_REACHED);
    return;
  }
  if (dailyLimit > 0 && !(await usage.tryConsume(day, dailyLimit))) {
    refuse(DAILY_LIMIT_REACHED);
    return;
  }
  next();
}

// Tests start every case without an open cooldown.
export function resetUsageGuards() {
  cooldownUntil = 0;
}

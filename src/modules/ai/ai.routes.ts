import express, { type RequestHandler } from 'express';
import AiController from './ai.controller.ts';
import { isAiConfigured } from './config.ts';
import { aiRateLimit, searchRateLimit } from './rateLimit.ts';
import { aiEnabledGuard, dailyLimitGuard, providerCooldownGuard } from './usageGuard.ts';
import { requireAuth } from '../auth/auth.middleware.ts';

const router = express.Router();

// Every AI endpoint except search needs the selected provider's key (FR-23): ANTHROPIC_API_KEY,
// or GEMINI_API_KEY with LLM_PROVIDER=gemini. Search works without it.
const requireAiKey: RequestHandler = (_req, res, next) => {
  if (!isAiConfigured()) {
    res.status(503).json({ message: 'AI features are not configured' });
    return;
  }
  next();
};

// Search uses local embeddings only: public, like the posts, with its own per-IP limit.
router.get('/search', searchRateLimit, AiController.search);
// Saved chats belong to a user; they need no model call, so no key either.
router.get('/threads', requireAuth, AiController.listThreads);
router.get('/threads/:id', requireAuth, AiController.getThread);
router.delete('/threads/:id', requireAuth, AiController.deleteThread);
// Model calls cost money (or free-tier quota), so they need a login. Guards, cheapest first: login,
// kill switch, key, provider cooldown after a 429, per-client rate limit, then the user's and the
// app-wide daily limits (counted last, so a refused request does not use them up).
const modelGuards = [requireAuth, aiEnabledGuard, requireAiKey, providerCooldownGuard, aiRateLimit, dailyLimitGuard];
router.post('/ask', ...modelGuards, AiController.ask);
router.post('/chat', ...modelGuards, AiController.chat);
router.post('/posts/:id/summary', ...modelGuards, AiController.summary);
router.post('/posts/:id/tags', ...modelGuards, AiController.tags);

export default router;

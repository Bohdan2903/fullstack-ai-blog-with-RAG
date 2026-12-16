import express, { type RequestHandler } from 'express';
import AiController from './ai.controller.ts';
import { isAiConfigured } from './config.ts';
import { aiRateLimit } from './rateLimit.ts';
import { aiEnabledGuard, dailyLimitGuard, providerCooldownGuard } from './usageGuard.ts';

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

router.get('/search', AiController.search);
// Saved chats need no model call, so no key either.
router.get('/threads', AiController.listThreads);
router.get('/threads/:id', AiController.getThread);
router.delete('/threads/:id', AiController.deleteThread);
// Model calls cost money (or free-tier quota). Guards, cheapest first: kill switch, key, provider
// cooldown after a 429, per-client rate limit, then the app-wide daily limit (counted last, so a
// refused request does not use it up).
const modelGuards = [aiEnabledGuard, requireAiKey, providerCooldownGuard, aiRateLimit, dailyLimitGuard];
router.post('/ask', ...modelGuards, AiController.ask);
router.post('/chat', ...modelGuards, AiController.chat);
router.post('/posts/:id/summary', ...modelGuards, AiController.summary);
router.post('/posts/:id/tags', ...modelGuards, AiController.tags);

export default router;

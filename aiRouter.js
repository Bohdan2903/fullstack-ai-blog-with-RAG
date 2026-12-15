import express from 'express';
import AiController from './AiController.js';
import { isAiConfigured } from './ai/config.js';

const router = express.Router();

// Every AI endpoint except search needs the selected provider's key (FR-23): ANTHROPIC_API_KEY,
// or GEMINI_API_KEY with LLM_PROVIDER=gemini. Search works without it.
function requireAiKey(req, res, next) {
  if (!isAiConfigured()) {
    return res.status(503).json({ message: 'AI features are not configured' });
  }
  return next();
}

router.get('/search', AiController.search);
router.post('/ask', requireAiKey, AiController.ask);
router.post('/chat', requireAiKey, AiController.chat);
router.post('/posts/:id/summary', requireAiKey, AiController.summary);
router.post('/posts/:id/tags', requireAiKey, AiController.tags);

export default router;

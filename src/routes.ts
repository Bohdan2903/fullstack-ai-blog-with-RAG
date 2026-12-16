import express from 'express';
import postsRouter from './modules/posts/posts.routes.ts';
import aiRouter from './modules/ai/ai.routes.ts';

// The /api router: one sub-router per feature module (an auth module mounts here too).
const router = express.Router();

router.use('/posts', postsRouter);
router.use('/ai', aiRouter);

export default router;

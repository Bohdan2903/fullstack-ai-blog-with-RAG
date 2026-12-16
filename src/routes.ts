import express from 'express';
import postsRouter from './modules/posts/posts.routes.ts';
import aiRouter from './modules/ai/ai.routes.ts';
import authRouter from './modules/auth/auth.routes.ts';

// The /api router: one sub-router per feature module.
const router = express.Router();

router.use('/auth', authRouter);
router.use('/posts', postsRouter);
router.use('/ai', aiRouter);

export default router;

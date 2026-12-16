import express from 'express';
import PostController from './posts.controller.ts';
import { requireAuth } from '../auth/auth.middleware.ts';
import { validateBody } from '../../shared/http/validate.ts';
import { createPostSchema, updatePostSchema } from './posts.schemas.ts';

// Mounted at /api/posts (src/routes.ts). Reading is public; writing needs a login, and changing
// or deleting a post needs its owner or an admin (posts.service.ts canEdit).
const postsRouter = express.Router();

postsRouter.post('/', requireAuth, validateBody(createPostSchema), PostController.create);
postsRouter.get('/', PostController.getAll);
// Before '/:id', so "tags" is not taken for a post id.
postsRouter.get('/tags', PostController.tags);
postsRouter.get('/:id', PostController.getOne);
postsRouter.put('/', requireAuth, validateBody(updatePostSchema), PostController.update);
postsRouter.delete('/:id', requireAuth, PostController.delete);

export default postsRouter;

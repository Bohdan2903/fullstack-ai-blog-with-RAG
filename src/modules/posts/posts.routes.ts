import express from 'express';
import PostController from './posts.controller.ts';
import { requireAuth } from '../auth/auth.middleware.ts';
import { validateBody } from '../../shared/http/validate.ts';
import { createPostSchema, legacyUpdatePostSchema, updatePostSchema } from './posts.schemas.ts';

// Mounted at /api/posts (src/routes.ts). Reading is public; writing needs a login, and changing
// or deleting a post needs its owner or an admin (posts.service.ts canEdit).
const postsRouter = express.Router();

postsRouter.post('/', requireAuth, validateBody(createPostSchema), PostController.create);
postsRouter.get('/', PostController.getAll);
// Before '/:id', so "tags" is not taken for a post id.
postsRouter.get('/tags', PostController.tags);
postsRouter.get('/:id', PostController.getOne);
postsRouter.put('/:id', requireAuth, validateBody(updatePostSchema), PostController.update);
// The old form with `_id` in the body, for pages loaded before the deploy. Remove next release.
postsRouter.put('/', requireAuth, validateBody(legacyUpdatePostSchema), PostController.legacyUpdate);
postsRouter.delete('/:id', requireAuth, PostController.delete);

export default postsRouter;

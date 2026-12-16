import express from 'express';
import PostController from './posts.controller.ts';

// Mounted at /api/posts (src/routes.ts).
const postsRouter = express.Router();

postsRouter.post('/', PostController.create);
postsRouter.get('/', PostController.getAll);
postsRouter.get('/:id', PostController.getOne);
postsRouter.put('/', PostController.update);
postsRouter.delete('/:id', PostController.delete);

export default postsRouter;

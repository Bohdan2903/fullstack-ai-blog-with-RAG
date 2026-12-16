import express from 'express';
import { requireAuth, requireRole } from '../auth/auth.middleware.ts';
import { validateBody } from '../../shared/http/validate.ts';
import AdminController from './admin.controller.ts';
import { roleSchema } from './admin.schemas.ts';

// Mounted at /api/admin (src/routes.ts). Every route: logged in (401) and an admin (403).
const adminRouter = express.Router();

adminRouter.use(requireAuth, requireRole('admin'));
adminRouter.get('/stats', AdminController.stats);
adminRouter.get('/users', AdminController.users);
adminRouter.patch('/users/:id/role', validateBody(roleSchema), AdminController.setRole);

export default adminRouter;

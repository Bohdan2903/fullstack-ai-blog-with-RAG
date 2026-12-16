import type { Request, Response } from 'express';
import HttpError from '../../shared/http/HttpError.ts';
import { currentUser } from '../auth/auth.middleware.ts';
import AdminService from './admin.service.ts';
import { usersQuerySchema } from './admin.schemas.ts';
import type { Role } from '../auth/db/schema.ts';

// Behind requireAuth + requireRole('admin') (admin.routes.ts).
class AdminController {
  async stats(_req: Request, res: Response) {
    res.json(await AdminService.stats());
  }

  async users(req: Request, res: Response) {
    const parsed = usersQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new HttpError(
        400,
        'Invalid query',
        parsed.error.issues.map((i) => ({ field: i.path.join('.') || '(query)', message: i.message })),
      );
    }
    res.json(await AdminService.listUsers(parsed.data));
  }

  async setRole(req: Request<{ id: string }, unknown, { role: Role }>, res: Response) {
    res.json(await AdminService.setRole(currentUser(req).id, req.params.id, req.body.role));
  }
}

export default new AdminController();

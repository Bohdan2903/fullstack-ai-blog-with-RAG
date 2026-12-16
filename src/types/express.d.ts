// req.user, set by requireAuth (src/modules/auth/auth.middleware.ts). A declaration file, so Node
// never loads it; tsc picks it up through the tsconfig include.
import type { AuthUser } from '../modules/auth/tokens.ts';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export {};

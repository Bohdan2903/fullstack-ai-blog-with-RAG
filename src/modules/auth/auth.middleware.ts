import type { RequestHandler } from 'express';
import HttpError from '../../shared/http/HttpError.ts';
import { verifyAccessToken, type AuthUser } from './tokens.ts';
import { eq } from 'drizzle-orm';
import { getDb } from './db/index.ts';
import { users, type Role } from './db/schema.ts';

const bearer = (header: string | undefined) => {
  const match = /^Bearer (\S+)$/i.exec(header ?? '');
  return match?.[1];
};

// 401 unless the request carries a valid access token; sets req.user. Stateless: the token is
// verified with the key, no database read. The WWW-Authenticate header (RFC 6750) says whether a
// token was missing or was sent but is invalid or expired; the client then refreshes the session.
export const requireAuth: RequestHandler = async (req, res, next) => {
  const token = bearer(req.headers.authorization);
  const user = token ? await verifyAccessToken(token) : null;
  if (!user) {
    res.set('WWW-Authenticate', token ? 'Bearer error="invalid_token"' : 'Bearer');
    next(new HttpError(401, 'Authentication required'));
    return;
  }
  req.user = user;
  next();
};

// After requireAuth: 403 unless the user has one of the roles (the /api/admin routes). The role
// is checked in the database too, not only in the token: a demoted admin loses access at once
// instead of keeping it until the access token expires (up to 15 minutes). One small query per
// request, on these routes only.
export function requireRole(...roles: Role[]): RequestHandler {
  const forbidden = () => new HttpError(403, 'You do not have permission to do this');
  return async (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      next(forbidden());
      return;
    }
    const [row] = await getDb().select({ role: users.role }).from(users).where(eq(users.id, req.user.id)).limit(1);
    if (!row || !roles.includes(row.role)) {
      next(forbidden());
      return;
    }
    next();
  };
}

// The user set by requireAuth. For handlers mounted behind it.
export function currentUser(req: { user?: AuthUser }): AuthUser {
  if (!req.user) throw new HttpError(401, 'Authentication required');
  return req.user;
}

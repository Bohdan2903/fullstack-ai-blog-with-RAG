import type { RequestHandler } from 'express';
import HttpError from '../../shared/http/HttpError.ts';
import { verifyAccessToken, type AuthUser } from './tokens.ts';
import type { Role } from './db/schema.ts';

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

// After requireAuth: 403 unless the user has one of the roles (the /api/admin routes).
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      next(new HttpError(403, 'You do not have permission to do this'));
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

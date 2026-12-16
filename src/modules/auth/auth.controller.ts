import type { CookieOptions, Request, Response } from 'express';
import HttpError from '../../shared/http/HttpError.ts';
import AuthService, { type Session } from './auth.service.ts';
import { REFRESH_COOKIE, REFRESH_COOKIE_PATH } from './auth.config.ts';
import { currentUser } from './auth.middleware.ts';
import type { LoginInput, RegisterInput } from './auth.schemas.ts';

// The refresh token travels only in this cookie: not readable by scripts, sent only to /api/auth,
// never on cross-site requests. Secure is fine on http://localhost too (browsers allow it there).
const cookieOptions = (expires?: Date): CookieOptions => ({
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: REFRESH_COOKIE_PATH,
  ...(expires ? { expires } : {}),
});

function sendSession(res: Response, session: Session, status = 200) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, cookieOptions(session.refreshExpiresAt));
  res.status(status).json({ accessToken: session.accessToken, user: session.user });
}

const refreshCookie = (req: Request): string | undefined => {
  const value: unknown = req.cookies?.[REFRESH_COOKIE];
  return typeof value === 'string' && value ? value : undefined;
};

// Bodies are already validated and cleaned by validateBody (auth.routes.ts).
class AuthController {
  async register(req: Request<object, unknown, RegisterInput>, res: Response) {
    sendSession(res, await AuthService.register(req.body), 201);
  }

  async login(req: Request<object, unknown, LoginInput>, res: Response) {
    sendSession(res, await AuthService.login(req.body));
  }

  async refresh(req: Request, res: Response) {
    try {
      sendSession(res, await AuthService.refresh(refreshCookie(req)));
    } catch (err) {
      // A dead token should not be sent again.
      if (err instanceof HttpError && err.status === 401) res.clearCookie(REFRESH_COOKIE, cookieOptions());
      throw err;
    }
  }

  async logout(req: Request, res: Response) {
    await AuthService.logout(refreshCookie(req));
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
    res.status(204).end();
  }

  async me(req: Request, res: Response) {
    const user = await AuthService.me(currentUser(req).id);
    if (!user) throw new HttpError(401, 'Authentication required');
    res.json(user);
  }
}

export default new AuthController();

import type { CookieOptions, Request, Response } from 'express';
import HttpError from '../../shared/http/HttpError.ts';
import AuthService, { type Session } from './auth.service.ts';
import { REFRESH_COOKIE, REFRESH_COOKIE_PATH } from './auth.config.ts';
import { currentUser } from './auth.middleware.ts';
import type { LoginInput, RegisterInput, ResetPasswordInput } from './auth.schemas.ts';
import AccountMail, { mailEnabled } from './accountMail.service.ts';
import { googleConfig } from './auth.config.ts';

// Mail goes out after the response: a slow or failing SMTP server never slows down or fails the
// request. Failures are logged without the mail's content (it holds a token).
function inBackground(what: string, task: Promise<unknown>) {
  task.catch((err: unknown) => console.error(`[mail] ${what} failed:`, err instanceof Error ? err.message : err));
}

const FORGOT_SENT = 'If an account exists for this email, we sent a link to reset the password.';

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
    const session = await AuthService.register(req.body);
    sendSession(res, session, 201);
    if (mailEnabled()) inBackground('verification mail', AccountMail.sendVerification(session.user));
  }

  // Which sign-in features this server has configured, for the client to show or hide them.
  options(_req: Request, res: Response) {
    res.json({ google: googleConfig() !== null, email: mailEnabled() });
  }

  async verifyEmail(req: Request<object, unknown, { token: string }>, res: Response) {
    res.json({ user: await AccountMail.verifyEmail(req.body.token) });
  }

  async resendVerification(req: Request, res: Response) {
    await AccountMail.resendVerification(currentUser(req).id);
    res.status(202).json({ message: 'We sent a new link. Check your inbox.' });
  }

  async forgotPassword(req: Request<object, unknown, { email: string }>, res: Response) {
    if (!mailEnabled()) throw new HttpError(503, 'Email is not set up on this server');
    inBackground('reset mail', AccountMail.forgotPassword(req.body.email));
    res.status(202).json({ message: FORGOT_SENT });
  }

  async resetPassword(req: Request<object, unknown, ResetPasswordInput>, res: Response) {
    await AccountMail.resetPassword(req.body.token, req.body.password);
    res.status(204).end();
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

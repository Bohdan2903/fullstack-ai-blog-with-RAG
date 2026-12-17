import type { CookieOptions, Request, Response } from 'express';
import HttpError from '../../shared/http/HttpError.ts';
import { describeError } from '../../shared/http/errorLog.ts';
import AuthService, { type Session } from './auth.service.ts';
import { REFRESH_COOKIE, REFRESH_COOKIE_PATH } from './auth.config.ts';
import { currentUser } from './auth.middleware.ts';
import type { LoginInput, RegisterInput, ResetPasswordInput } from './auth.schemas.ts';
import AccountMail, { mailEnabled } from './accountMail.service.ts';
import { codeChallenge, getGoogleClient, randomValue } from './google.ts';
import GoogleAuth from './googleAuth.service.ts';

// The Google sign-in in progress: state, PKCE verifier, nonce and where to go afterwards. SameSite
// is Lax, not Strict: the callback is a navigation coming from Google, and a Strict cookie would not
// be sent with it. Only for the Google routes, 10 minutes.
const GOOGLE_COOKIE = 'oauth_google';
const googleCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/api/auth/google',
  maxAge: 10 * 60 * 1000,
};

interface GoogleFlow {
  state: string;
  verifier: string;
  nonce: string;
  returnTo: string;
}

// A path on this site; anything else ("//host", "/\\host", a full URL) becomes "/".
const safeReturnPath = (value: unknown) => (typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : '/');

function readGoogleFlow(req: Request): GoogleFlow | null {
  const raw: unknown = req.cookies?.[GOOGLE_COOKIE];
  if (typeof raw !== 'string') return null;
  try {
    const flow = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<GoogleFlow>;
    const { state, verifier, nonce } = flow;
    if (typeof state !== 'string' || typeof verifier !== 'string' || typeof nonce !== 'string') return null;
    return { state, verifier, nonce, returnTo: safeReturnPath(flow.returnTo) };
  } catch {
    return null;
  }
}

// Mail goes out after the response: a slow or failing SMTP server never slows down or fails the
// request. Failures are logged without the mail's content (it holds a token).
function inBackground(what: string, task: Promise<unknown>) {
  task.catch((err: unknown) => console.error(`[mail] ${what} failed: ${describeError(err)}`));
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
    res.json({ google: getGoogleClient() !== null, email: mailEnabled() });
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

  // Starts Google sign-in (a page navigation, so errors are redirects to the login page).
  googleStart(req: Request, res: Response) {
    const google = getGoogleClient();
    if (!google) {
      res.redirect(302, '/login?error=google_unavailable');
      return;
    }
    const flow: GoogleFlow = { state: randomValue(), verifier: randomValue(), nonce: randomValue(), returnTo: safeReturnPath(req.query.returnTo) };
    res.cookie(GOOGLE_COOKIE, Buffer.from(JSON.stringify(flow)).toString('base64url'), googleCookieOptions);
    res.redirect(302, google.authUrl({ state: flow.state, codeChallenge: codeChallenge(flow.verifier), nonce: flow.nonce }));
  }

  // Google sends the browser back here. On success the refresh cookie is set and the browser goes
  // back into the app, whose usual refresh on page load logs it in.
  async googleCallback(req: Request, res: Response) {
    const flow = readGoogleFlow(req);
    res.clearCookie(GOOGLE_COOKIE, { ...googleCookieOptions, maxAge: undefined });
    const fail = (reason: string) => {
      console.warn(`[auth] Google sign-in failed: ${reason}`);
      res.redirect(302, '/login?error=google');
    };
    const google = getGoogleClient();
    const { code, state, error } = req.query;
    if (!google) return fail('not configured');
    if (typeof error === 'string') return fail(`Google answered ${error}`);
    if (!flow || typeof state !== 'string' || state !== flow.state) return fail('state mismatch or no sign-in in progress');
    if (typeof code !== 'string' || !code) return fail('no code');
    try {
      const session = await GoogleAuth.signIn(await google.profile(code, flow.verifier, flow.nonce));
      res.cookie(REFRESH_COOKIE, session.refreshToken, cookieOptions(session.refreshExpiresAt));
      res.redirect(302, flow.returnTo);
    } catch (err) {
      fail(describeError(err));
    }
  }

  // Step one: mail the confirmation link. Unlike the other mails this one waits for the send, so
  // a failing SMTP server is reported instead of leaving the user waiting for a mail that never
  // comes - there is no second chance to notice, the next step needs the link.
  async requestAccountDeletion(req: Request, res: Response) {
    await AccountMail.requestAccountDeletion(currentUser(req).id);
    res.status(202).json({ message: 'We sent a link to confirm deleting your account. It expires in 15 minutes.' });
  }

  // Step two: the link's token, sent by the confirmation page. The session ends here whatever
  // happened, so the browser is not left holding a cookie for an account that is gone.
  async confirmAccountDeletion(req: Request<object, unknown, { token: string }>, res: Response) {
    await AccountMail.confirmAccountDeletion(req.body.token);
    res.clearCookie(REFRESH_COOKIE, cookieOptions());
    res.status(204).end();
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

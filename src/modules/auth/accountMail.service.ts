import { and, eq, gt, isNull } from 'drizzle-orm';
import HttpError from '../../shared/http/HttpError.ts';
import { countHit, resetCounters } from '../../shared/http/counterStore.ts';
import { getMailer, type Mailer } from '../../shared/mail/mailer.ts';
import { appUrl } from './auth.config.ts';
import { getDb } from './db/index.ts';
import { emailTokens, refreshTokens, users, type EmailTokenPurpose, type User } from './db/schema.ts';
import { hashPassword } from './passwords.ts';
import { hashRefreshToken as hashToken, newRefreshToken as newToken } from './tokens.ts';
import { publicUser, type PublicUser } from './auth.service.ts';

// Mail links: verify the email address, reset a forgotten password. A link carries a random
// single-use token; only its SHA-256 hash is stored (email_tokens). The link opens a page of the
// app, which POSTs the token: a GET would be used up by mail scanners that open links in advance.

const LIFETIME_MS: Record<EmailTokenPurpose, number> = { verify: 24 * 3600 * 1000, reset: 3600 * 1000 };
// At most one mail of each kind per user per minute: anyone can ask the site to mail an address.
const RESEND_AFTER_MS = 60 * 1000;
const INVALID_LINK = 'This link is invalid or has expired';
export const MAIL_OFF = 'Email is not set up on this server';

// Mail needs a mailer and a public URL for the links.
function mailSetup(): { mailer: Mailer; base: string } | null {
  const mailer = getMailer();
  const base = appUrl();
  return mailer && base ? { mailer, base } : null;
}

export const mailEnabled = (): boolean => mailSetup() !== null;

// Anyone can sign up with any address, so the site can be made to mail strangers. Mails carry no
// user-written text (no name), and the whole app sends at most MAIL_DAILY_LIMIT a UTC day (default
// 100, counted in the shared counter store, so a deploy does not reset it), well under Gmail's own
// daily cap. Over it, mails are skipped.
const DAY_MS = 24 * 3600 * 1000;
async function withinDailyMailCap(): Promise<boolean> {
  const limit = Number.parseInt(process.env.MAIL_DAILY_LIMIT ?? '', 10);
  const cap = Number.isNaN(limit) ? 100 : Math.max(0, limit);
  const { count } = await countHit('mail:day', DAY_MS);
  if (count > cap) {
    console.warn('[mail] daily mail limit reached; mail skipped');
    return false;
  }
  return true;
}

// Tests start every case with a fresh count.
export function resetMailCap() {
  resetCounters();
}

// Replaces the user's earlier link of this kind with a new one. Null when one was issued less than a
// minute ago.
async function issueToken(userId: string, purpose: EmailTokenPurpose): Promise<string | null> {
  const db = getDb();
  return db.transaction(async (tx) => {
    const recent = await tx
      .select({ id: emailTokens.id })
      .from(emailTokens)
      .where(
        and(eq(emailTokens.userId, userId), eq(emailTokens.purpose, purpose), gt(emailTokens.createdAt, new Date(Date.now() - RESEND_AFTER_MS))),
      )
      .limit(1);
    if (recent.length) return null;
    await tx.delete(emailTokens).where(and(eq(emailTokens.userId, userId), eq(emailTokens.purpose, purpose)));
    const token = newToken();
    await tx.insert(emailTokens).values({
      userId,
      purpose,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LIFETIME_MS[purpose]),
    });
    return token;
  });
}

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Uses a token: deletes it and returns its user id, or throws 400 if it is unknown, expired or of
// another kind.
async function consumeToken(tx: Tx, token: string, purpose: EmailTokenPurpose): Promise<string> {
  const [row] = await tx
    .delete(emailTokens)
    .where(and(eq(emailTokens.tokenHash, hashToken(token)), eq(emailTokens.purpose, purpose), gt(emailTokens.expiresAt, new Date())))
    .returning({ userId: emailTokens.userId });
  if (!row) throw new HttpError(400, INVALID_LINK);
  // Any other link of the same kind is no longer needed.
  await tx.delete(emailTokens).where(and(eq(emailTokens.userId, row.userId), eq(emailTokens.purpose, purpose)));
  return row.userId;
}

const link = (base: string, page: string, token: string) => `${base}/${page}?token=${encodeURIComponent(token)}`;

class AccountMailService {
  // Sends the verification mail. False if one was sent less than a minute ago.
  async sendVerification(user: Pick<User, 'id' | 'email'>): Promise<boolean> {
    const setup = mailSetup();
    if (!setup) throw new HttpError(503, MAIL_OFF);
    const token = await issueToken(user.id, 'verify');
    if (!token) return false;
    if (!(await withinDailyMailCap())) return true;
    await setup.mailer.send({
      to: user.email,
      subject: 'Confirm your email',
      text: [
        'Hi,',
        '',
        'Open this link to confirm your email address for the blog:',
        link(setup.base, 'verify-email', token),
        '',
        'The link works once and expires in 24 hours. If you did not sign up, ignore this mail.',
      ].join('\n'),
    });
    return true;
  }

  // For a logged-in user who wants the mail again.
  async resendVerification(userId: string): Promise<void> {
    if (!mailEnabled()) throw new HttpError(503, MAIL_OFF);
    const [user] = await getDb().select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw new HttpError(401, 'Authentication required');
    if (user.emailVerifiedAt) throw new HttpError(409, 'Your email is already verified');
    if (!(await this.sendVerification(user))) throw new HttpError(429, 'We just sent a mail. Wait a minute before asking again.');
  }

  async verifyEmail(token: string): Promise<PublicUser> {
    return getDb().transaction(async (tx) => {
      const userId = await consumeToken(tx, token, 'verify');
      await tx.update(users).set({ emailVerifiedAt: new Date() }).where(and(eq(users.id, userId), isNull(users.emailVerifiedAt)));
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!user) throw new HttpError(400, INVALID_LINK);
      return publicUser(user);
    });
  }

  // Sends a reset link if the email belongs to a user. The caller answers the same way either way,
  // before this finishes, so neither the answer nor its timing tells whether the account exists.
  async forgotPassword(email: string): Promise<void> {
    const setup = mailSetup();
    if (!setup) return;
    const [user] = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
    if (!user) return;
    const token = await issueToken(user.id, 'reset');
    if (!token || !(await withinDailyMailCap())) return;
    await setup.mailer.send({
      to: user.email,
      subject: 'Reset your password',
      text: [
        'Hi,',
        '',
        'Someone (hopefully you) asked to reset the password for your blog account. Open this link to choose a new one:',
        link(setup.base, 'reset-password', token),
        '',
        'The link works once and expires in 1 hour. If you did not ask for it, ignore this mail: your password stays the same.',
      ].join('\n'),
    });
  }

  // Sets the new password and ends every session of the user. Opening the mail link also proves the
  // address, so the email counts as verified.
  async resetPassword(token: string, password: string): Promise<void> {
    const passwordHash = await hashPassword(password);
    await getDb().transaction(async (tx) => {
      const userId = await consumeToken(tx, token, 'reset');
      const [user] = await tx.select({ verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
      await tx
        .update(users)
        .set({ passwordHash, emailVerifiedAt: user?.verifiedAt ?? new Date() })
        .where(eq(users.id, userId));
      await tx.delete(refreshTokens).where(eq(refreshTokens.userId, userId));
    });
  }
}

export default new AccountMailService();

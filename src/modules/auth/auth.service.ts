import { createHash, randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import HttpError from '../../shared/http/HttpError.ts';
import { countHit } from '../../shared/http/counterStore.ts';
import { getAuthConfig } from './auth.config.ts';
import { getDb } from './db/index.ts';
import { refreshTokens, users, type Role, type User } from './db/schema.ts';
import { burnPasswordCheck, hashPassword, verifyPassword } from './passwords.ts';
import { hashRefreshToken, newRefreshToken, signAccessToken } from './tokens.ts';
import type { LoginInput, RegisterInput } from './auth.schemas.ts';

// What the API returns about a user (never the password hash).
export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  emailVerified: boolean;
}

// A login, a registration or a refresh: the access token for the body, the refresh token for the cookie.
export interface Session {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: PublicUser;
}

export const publicUser = (u: User): PublicUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  emailVerified: u.emailVerifiedAt !== null,
});

const INVALID_LOGIN = 'Invalid email or password';

// Refresh tokens are single use. A used one presented again within this time is two tabs (which
// share the cookie) refreshing at once: refused, nothing revoked. Later, it is a copied token: its
// whole family (every token since that login) is revoked, so the thief and the owner both have to
// log in again, and the owner notices.
const REUSE_GRACE_MS = 30_000;
// Used tokens are kept this long to recognise a copy; older ones are deleted on rotation.
const USED_TOKEN_KEEP_MS = 24 * 3600 * 1000;

// Password guessing spread over many IPs gets past the per-IP limit, so attempts are also counted
// per email: LOGIN_ATTEMPTS_PER_ACCOUNT per 15 minutes. The key is a hash of the email, whether or
// not an account has it, and the answer is the same either way: the limit says nothing about which
// emails exist. A temporary backoff, not a lock: at worst the owner waits 15 minutes (or resets the
// password, or signs in with Google).
const LOGIN_WINDOW_MS = 15 * 60_000;
async function countLoginAttempt(email: string) {
  const max = getAuthConfig().loginAttemptsPerAccount;
  if (max === 0) return;
  const key = `login:${createHash('sha256').update(email).digest('hex')}`;
  const { count, resetAt } = await countHit(key, LOGIN_WINDOW_MS);
  if (count > max) {
    const seconds = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
    throw new HttpError(429, `Too many login attempts for this account. Try again in ${Math.ceil(seconds / 60)} minutes.`, undefined, {
      'Retry-After': String(seconds),
    });
  }
}

// Postgres unique violation (23505), as postgres.js and PGlite report it (directly or as the cause).
function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) => (typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined);
  return code(err) === '23505' || code((err as { cause?: unknown })?.cause) === '23505';
}

export type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

class AuthService {
  // Inserts a refresh token row and builds the session. `db` may be a transaction. A login starts a
  // new token family; a refresh continues its family.
  async issueSession(db: Tx | ReturnType<typeof getDb>, user: User, familyId: string = randomUUID()): Promise<Session> {
    const refreshToken = newRefreshToken();
    const refreshExpiresAt = new Date(Date.now() + getAuthConfig().refreshTokenDays * 24 * 3600 * 1000);
    await db
      .insert(refreshTokens)
      .values({ userId: user.id, tokenHash: hashRefreshToken(refreshToken), familyId, expiresAt: refreshExpiresAt });
    const accessToken = await signAccessToken({ id: user.id, role: user.role, name: user.name, verified: Boolean(user.emailVerifiedAt) });
    return { accessToken, refreshToken, refreshExpiresAt, user: publicUser(user) };
  }

  // New users are always role "user"; the schema has already dropped any `role` in the body.
  async register({ email, password, name }: RegisterInput): Promise<Session> {
    const db = getDb();
    const passwordHash = await hashPassword(password);
    let user: User | undefined;
    try {
      [user] = await db.insert(users).values({ email, name, passwordHash, role: 'user' }).returning();
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists');
      throw err;
    }
    if (!user) throw new Error('The user was not created');
    return this.issueSession(db, user);
  }

  // The same 401 for an unknown email and a wrong password, and the same bcrypt work for both.
  async login({ email, password }: LoginInput): Promise<Session> {
    // Before the password check, so refused guesses cost no bcrypt work either.
    await countLoginAttempt(email);
    const db = getDb();
    const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
    // Unknown email, or a user without a password (Google sign-up): the same answer and work.
    if (!user?.passwordHash) {
      await burnPasswordCheck(password);
      throw new HttpError(401, INVALID_LOGIN);
    }
    if (!(await verifyPassword(password, user.passwordHash))) throw new HttpError(401, INVALID_LOGIN);
    // Expired tokens of this user are cleaned up on login.
    await db.delete(refreshTokens).where(and(eq(refreshTokens.userId, user.id), lt(refreshTokens.expiresAt, new Date())));
    return this.issueSession(db, user);
  }

  // Rotation: the presented token is marked used and a new one of its family issued, in one
  // transaction, so a token works once (see REUSE_GRACE_MS for a used one presented again). Role,
  // name and verification come from the database, so changes apply on refresh.
  async refresh(token: string | undefined): Promise<Session> {
    if (!token) throw new HttpError(401, 'No session');
    type Outcome = { kind: 'ok'; session: Session } | { kind: 'expired' } | { kind: 'reused'; userId: string };
    const outcome = await getDb().transaction(async (tx): Promise<Outcome> => {
      const now = new Date();
      const [row] = await tx
        .select({ id: refreshTokens.id, userId: refreshTokens.userId, familyId: refreshTokens.familyId, usedAt: refreshTokens.usedAt })
        .from(refreshTokens)
        .where(and(eq(refreshTokens.tokenHash, hashRefreshToken(token)), gt(refreshTokens.expiresAt, now)))
        .limit(1);
      if (!row) return { kind: 'expired' };
      if (row.usedAt) {
        if (now.getTime() - row.usedAt.getTime() < REUSE_GRACE_MS) return { kind: 'expired' };
        await tx.delete(refreshTokens).where(eq(refreshTokens.familyId, row.familyId));
        // Returned, not thrown: throwing would roll the revocation back.
        return { kind: 'reused', userId: row.userId };
      }
      // Only one of two concurrent refreshes with the same token gets the row.
      const [claimed] = await tx
        .update(refreshTokens)
        .set({ usedAt: now })
        .where(and(eq(refreshTokens.id, row.id), isNull(refreshTokens.usedAt)))
        .returning({ id: refreshTokens.id });
      if (!claimed) return { kind: 'expired' };
      await tx
        .delete(refreshTokens)
        .where(and(eq(refreshTokens.familyId, row.familyId), lt(refreshTokens.usedAt, new Date(now.getTime() - USED_TOKEN_KEEP_MS))));
      const [user] = await tx.select().from(users).where(eq(users.id, row.userId)).limit(1);
      if (!user) return { kind: 'expired' };
      return { kind: 'ok', session: await this.issueSession(tx, user, row.familyId) };
    });
    if (outcome.kind === 'reused') {
      console.warn(`[auth] a used refresh token was presented again: user ${outcome.userId}, that login's sessions revoked`);
    }
    if (outcome.kind !== 'ok') throw new HttpError(401, 'Session expired');
    return outcome.session;
  }

  // Ends this login everywhere it was refreshed to (the whole token family).
  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const db = getDb();
    const [row] = await db
      .select({ familyId: refreshTokens.familyId })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, hashRefreshToken(token)))
      .limit(1);
    if (row) await db.delete(refreshTokens).where(eq(refreshTokens.familyId, row.familyId));
  }

  async me(userId: string): Promise<PublicUser | null> {
    const [user] = await getDb().select().from(users).where(eq(users.id, userId)).limit(1);
    return user ? publicUser(user) : null;
  }

  // For scripts/make-admin.ts. Returns the updated user, or null if the email is unknown.
  async setRole(email: string, role: Role): Promise<PublicUser | null> {
    const [user] = await getDb()
      .update(users)
      .set({ role })
      .where(eq(users.email, email.trim().toLowerCase()))
      .returning();
    return user ? publicUser(user) : null;
  }
}

export default new AuthService();

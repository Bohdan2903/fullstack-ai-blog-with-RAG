import { and, eq, gt, lt } from 'drizzle-orm';
import HttpError from '../../shared/http/HttpError.ts';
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

// Postgres unique violation (23505), as postgres.js and PGlite report it (directly or as the cause).
function isUniqueViolation(err: unknown): boolean {
  const code = (e: unknown) => (typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined);
  return code(err) === '23505' || code((err as { cause?: unknown })?.cause) === '23505';
}

export type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

class AuthService {
  // Inserts a refresh token row and builds the session. `db` may be a transaction.
  async issueSession(db: Tx | ReturnType<typeof getDb>, user: User): Promise<Session> {
    const refreshToken = newRefreshToken();
    const refreshExpiresAt = new Date(Date.now() + getAuthConfig().refreshTokenDays * 24 * 3600 * 1000);
    await db.insert(refreshTokens).values({ userId: user.id, tokenHash: hashRefreshToken(refreshToken), expiresAt: refreshExpiresAt });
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

  // Rotation: the presented token is deleted and a new one issued, in one transaction, so a token
  // works once. Role, name and verification come from the database, so changes apply on refresh.
  async refresh(token: string | undefined): Promise<Session> {
    if (!token) throw new HttpError(401, 'No session');
    const db = getDb();
    return db.transaction(async (tx) => {
      const [row] = await tx
        .delete(refreshTokens)
        .where(and(eq(refreshTokens.tokenHash, hashRefreshToken(token)), gt(refreshTokens.expiresAt, new Date())))
        .returning({ userId: refreshTokens.userId });
      if (!row) throw new HttpError(401, 'Session expired');
      const [user] = await tx.select().from(users).where(eq(users.id, row.userId)).limit(1);
      if (!user) throw new HttpError(401, 'Session expired');
      return this.issueSession(tx, user);
    });
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    await getDb().delete(refreshTokens).where(eq(refreshTokens.tokenHash, hashRefreshToken(token)));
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

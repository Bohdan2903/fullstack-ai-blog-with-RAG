import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { ACCESS_TOKEN_SECONDS, jwtSecret } from './auth.config.ts';
import { ROLES, type Role } from './db/schema.ts';

// Who is calling, as read from a verified access token (no database read per request).
export interface AuthUser {
  id: string;
  role: Role;
  name: string;
  // Email confirmed (or signed up with Google) when the token was issued; see access.ts.
  verified: boolean;
}

// Access token: a short-lived JWT, HS256 only.
export async function signAccessToken(user: AuthUser): Promise<string> {
  return new SignJWT({ role: user.role, name: user.name, ev: user.verified })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_SECONDS}s`)
    .sign(jwtSecret());
}

// The user in a valid token, or null for anything else (bad signature, expired, wrong algorithm,
// missing claims). The algorithm is pinned, so a token signed with "none" or RS256 is refused.
export async function verifyAccessToken(token: string): Promise<AuthUser | null> {
  try {
    const { payload } = await jwtVerify(token, jwtSecret(), { algorithms: ['HS256'] });
    const role = payload.role;
    if (typeof payload.sub !== 'string' || typeof payload.name !== 'string') return null;
    if (typeof role !== 'string' || !(ROLES as readonly string[]).includes(role)) return null;
    // Tokens from before the claim existed count as unverified until their next refresh.
    return { id: payload.sub, role: role as Role, name: payload.name, verified: payload.ev === true };
  } catch {
    return null;
  }
}

// Refresh token: 32 random bytes for the cookie; the database keeps only the SHA-256 hash. A fast
// hash (not bcrypt) is right here: the token is random, and the row is looked up by its hash.
export function newRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

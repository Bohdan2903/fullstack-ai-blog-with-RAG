import { randomBytes } from 'node:crypto';

// Auth settings, read at call time so tests can change them.
//   JWT_SECRET                  HS256 key for access tokens, at least 32 characters. Required in
//                               production; elsewhere a random per-process key is used (with a
//                               warning), so tokens stop working on restart.
//   BCRYPT_COST                 bcrypt work factor (default 12; tests use 4)
//   REFRESH_TOKEN_DAYS          refresh token lifetime (default 30)
//   AUTH_RATE_LIMIT_PER_MINUTE  register/login per client IP (default 10, refresh 6x, 0 = off)

export const ACCESS_TOKEN_SECONDS = 15 * 60;
export const REFRESH_COOKIE = 'refresh_token';
export const REFRESH_COOKIE_PATH = '/api/auth';

let devSecret: string | undefined;

function int(name: string, fallback: number): number {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isNaN(n) ? fallback : n;
}

export function jwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET?.trim();
  if (secret) {
    if (secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
    return new TextEncoder().encode(secret);
  }
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET is not set');
  if (!devSecret) {
    devSecret = randomBytes(32).toString('hex');
    console.warn('JWT_SECRET is not set: using a random key; sessions end when the server restarts');
  }
  return new TextEncoder().encode(devSecret);
}

export function getAuthConfig() {
  return {
    bcryptCost: Math.min(15, Math.max(4, int('BCRYPT_COST', 12))),
    refreshTokenDays: Math.max(1, int('REFRESH_TOKEN_DAYS', 30)),
    rateLimitPerMinute: Math.max(0, int('AUTH_RATE_LIMIT_PER_MINUTE', 10)),
  };
}

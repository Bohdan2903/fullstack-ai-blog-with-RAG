import { randomBytes } from 'node:crypto';

// Auth settings, read at call time so tests can change them.
//   JWT_SECRET                  HS256 key for access tokens, at least 32 characters. Required in
//                               production; elsewhere a random per-process key is used (with a
//                               warning), so tokens stop working on restart.
//   BCRYPT_COST                 bcrypt work factor (default 12; tests use 4)
//   REFRESH_TOKEN_DAYS          refresh token lifetime (default 30)
//   AUTH_RATE_LIMIT_PER_MINUTE  register/login per client IP (default 10, refresh 6x, 0 = off)
//   APP_URL                     the site's public origin, for links in mails and the Google
//                               redirect URI (default http://localhost:5173, the Vite dev server;
//                               required in production for mail and Google)
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET   Google sign-in (OAuth client of type "Web application")
//   SMTP_USER / SMTP_PASS (+ SMTP_HOST, SMTP_PORT, MAIL_FROM)   outgoing mail, see shared/mail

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
    // Login attempts per account (email) per 15 minutes, from any number of IPs. 0 turns it off.
    loginAttemptsPerAccount: Math.max(0, int('LOGIN_ATTEMPTS_PER_ACCOUNT', 10)),
  };
}

// Links are built from this, never from the request's Host header (which a client controls).
// Null in production without APP_URL: mail links and Google sign-in are then off.
export function appUrl(): string | null {
  const url = process.env.APP_URL?.trim().replace(/\/+$/, '');
  if (url) return url;
  return process.env.NODE_ENV === 'production' ? null : 'http://localhost:5173';
}

export function googleConfig(): { clientId: string; clientSecret: string; redirectUri: string } | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const base = appUrl();
  if (!clientId || !clientSecret || !base) return null;
  return { clientId, clientSecret, redirectUri: `${base}/api/auth/google/callback` };
}

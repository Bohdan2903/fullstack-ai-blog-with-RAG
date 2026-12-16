import type { AuthUser } from './tokens.ts';

// What an account with an unconfirmed email may do. Registration gives a session at once (and
// mail may be off), so these accounts are not locked out, only kept small: a burst of throwaway
// sign-ups cannot use up the demo's AI quota or flood the blog.
//   AI:     AI_UNVERIFIED_DAILY_LIMIT requests a day each (usageGuard.ts), and all of them together
//           at most AI_UNVERIFIED_POOL_DAILY_LIMIT, so verified users keep the rest of the app's.
//   Posts:  UNVERIFIED_POSTS_PER_DAY posts a day, no pictures (posts.service.ts).
// Confirming the email (or signing in with Google) lifts the limits from the next access token.
// Admins are never limited.
export function isLimited(user: AuthUser): boolean {
  return user.role !== 'admin' && !user.verified;
}

function nonNegativeInt(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

// 0 turns the limit off.
export const unverifiedPostsPerDay = () => nonNegativeInt('UNVERIFIED_POSTS_PER_DAY', 3);

export const PICTURES_NEED_VERIFIED_EMAIL = 'Confirm your email to add pictures to posts.';
export const UNVERIFIED_POSTS_LIMIT_REACHED =
  'Accounts with an unconfirmed email can write a few posts a day. Try again tomorrow, or confirm your email.';

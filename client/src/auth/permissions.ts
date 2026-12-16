// Who may edit or delete a post (API_CONTRACT: owner or admin). Posts without an owner (legacy) are admin only.
import type { Post, User } from '../types';

// Unconfirmed email (server: src/modules/auth/access.ts): a few posts and AI requests a day, no
// pictures. Admins are never limited. The server enforces it; this only shapes the UI.
export function isLimitedUser(user: User | null): boolean {
  return Boolean(user) && user!.role !== 'admin' && !user!.emailVerified;
}

export function canEditPost(user: User | null, post: Pick<Post, 'authorId'>): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return Boolean(post.authorId) && post.authorId === user.id;
}

// Who may edit or delete a post (API_CONTRACT: owner or admin). Posts without an owner (legacy) are admin only.
import type { Post, User } from '../types';

export function canEditPost(user: User | null, post: Pick<Post, 'authorId'>): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return Boolean(post.authorId) && post.authorId === user.id;
}

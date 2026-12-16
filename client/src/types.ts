// Response shapes of the REST API, from docs/ai/API_CONTRACT.md. Keep in sync with the backend.
import type { UIMessage } from 'ai';

// Post = { _id, author, title, content, tags, picture?, __v }. `picture` is a file name served at /<picture>.
export interface Post {
  _id: string;
  author: string;
  // Owner's user id. Legacy posts have none: only an admin may change them.
  authorId?: string;
  title: string;
  content: string;
  tags: string[];
  picture?: string;
  // ISO dates; posts from before timestamps have them only after npm run posts:backfill-dates.
  createdAt?: string;
  updatedAt?: string;
  __v: number;
}

// The fields the forms send (tags as a list; the API also accepts a comma-separated string).
// The author is set by the server from the logged-in user, so it is not sent.
export interface PostFields {
  title: string;
  content: string;
  tags: string[];
}

// GET /api/posts: one page, newest first.
export interface PostsPage {
  items: Post[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

// GET /api/posts/tags: the most used tags.
export interface TagCount {
  tag: string;
  count: number;
}

// Citation source of an answer, also used in data-sources parts.
export interface Source {
  postId: string;
  title: string;
  author: string;
}

// GET /api/ai/search
export interface SearchHit extends Source {
  score: number;
  snippet: string;
}

export interface SearchResponse {
  query: string;
  hits: SearchHit[];
}

// POST /api/ai/ask (non-streaming)
export interface AskResponse {
  answer: string;
  sources: Source[];
}

// POST /api/ai/posts/:id/summary
export interface SummaryResponse {
  summary: string;
}

// POST /api/ai/posts/:id/tags (suggested, not saved)
export interface TagsResponse {
  tags: string[];
}

// GET /api/ai/threads: one item per saved chat, newest first.
export interface ThreadSummary {
  threadId: string;
  title: string;
  updatedAt: string;
  turnCount: number;
}

// GET /api/ai/threads/:id: the chat as AI SDK UI messages.
export interface ThreadDetail {
  threadId: string;
  title: string;
  updatedAt: string;
  messages: UIMessage[];
}

// Error body of every non-2xx response: { "message": "..." }.
export interface ErrorBody {
  message: string;
}

// Auth (API_CONTRACT 0). Roles: a registered user is `user`; `admin` may change any post.
export type Role = 'user' | 'admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  emailVerified: boolean;
}

// GET /api/auth/options: which optional auth features this server has configured.
export interface AuthOptions {
  google: boolean;
  email: boolean;
}

// POST /api/auth/verify-email (200): the verified user. No login is needed for this call.
export interface VerifyEmailResponse {
  user: User;
}

// Plain { message } answers: resend-verification (202) and forgot-password (202).
export interface MessageResponse {
  message: string;
}

// POST /api/auth/register, /login and /refresh: the access token (kept in memory) and the user.
export interface AuthResult {
  accessToken: string;
  user: User;
}

// One problem of a 400 body. `field` is the request field name (email, password, name).
export interface ValidationIssue {
  field: string;
  message: string;
}

// 400 { message: "Invalid request body", errors: [{ field, message }] }
export interface ValidationErrorBody extends ErrorBody {
  errors: ValidationIssue[];
}

// Admin (API_CONTRACT 0.2). Every /api/admin route needs the admin role.
// GET /api/admin/stats
export interface AdminStats {
  users: { total: number; verified: number; admins: number; google: number; newLast7Days: number };
  posts: {
    total: number;
    // Posts from before logins: admin-only to edit.
    withoutOwner: number;
    newLast7Days: number;
    topAuthors: { name: string; count: number }[];
  };
  chats: { total: number };
  ai: {
    enabled: boolean;
    configured: boolean;
    provider: string;
    model: string;
    // Daily limits; 0 means no limit.
    dailyLimit: number;
    userDailyLimit: number;
    usedToday: number;
    // Seconds left of the pause after the provider answered 429 (0 = none).
    cooldownSeconds: number;
    // Seven entries, oldest first, today last, zeros included. Days are UTC (YYYY-MM-DD).
    last7Days: { day: string; count: number }[];
    // At most 5, largest first. name is null for a deleted user.
    topUsersToday: { userId: string; name: string | null; count: number }[];
  };
  features: { email: boolean; google: boolean };
}

// One row of GET /api/admin/users.
export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  emailVerified: boolean;
  hasPassword: boolean;
  google: boolean;
  createdAt: string;
}

// GET /api/admin/users?page=&limit=&q=, newest first.
export interface AdminUsersPage {
  items: AdminUser[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

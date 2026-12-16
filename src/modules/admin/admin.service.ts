import mongoose from 'mongoose';
import { count, desc, eq, gt, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import HttpError from '../../shared/http/HttpError.ts';
import Post from '../posts/post.model.ts';
import { getAiDeps } from '../ai/container.ts';
import { getConfig, isAiConfigured } from '../ai/config.ts';
import { cooldownSecondsLeft, userUsageKey, utcDay } from '../ai/usageGuard.ts';
import { getDb } from '../auth/db/index.ts';
import { oauthAccounts, refreshTokens, users, type Role } from '../auth/db/schema.ts';
import { mailEnabled } from '../auth/accountMail.service.ts';
import { getGoogleClient } from '../auth/google.ts';
import type { UsersQuery } from './admin.schemas.ts';

// The admin page: numbers from PostgreSQL (users), MongoDB (posts, chats, AI usage) and the running
// process (AI settings, provider cooldown), and the list of users with their roles.

const DAY_MS = 24 * 3600 * 1000;
const TOP = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  emailVerified: boolean;
  hasPassword: boolean;
  google: boolean;
  createdAt: Date;
}

// The columns of an AdminUser; the password hash itself is never read, only whether there is one.
const adminUserColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  role: users.role,
  emailVerified: sql<boolean>`${users.emailVerifiedAt} is not null`,
  hasPassword: sql<boolean>`${users.passwordHash} is not null`,
  google: sql<boolean>`exists (select 1 from ${oauthAccounts} where ${oauthAccounts.userId} = ${users.id} and ${oauthAccounts.provider} = 'google')`,
  createdAt: users.createdAt,
};

// The last `n` UTC days, oldest first, today last.
const lastDays = (n: number, now = new Date()) =>
  Array.from({ length: n }, (_, i) => utcDay(new Date(now.getTime() - (n - 1 - i) * DAY_MS)));

// A text pattern for ILIKE that matches `q` literally anywhere (%, _ and \ escaped).
const containing = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// A value inside raw sql`` goes to the driver as it is: a Date works with PGlite but postgres.js
// refuses it. gt() encodes it the way the column does (an ISO string).
export function userCountsQuery(since: Date) {
  return getDb()
    .select({
      total: count(),
      verified: count(users.emailVerifiedAt),
      admins: sql<number>`count(*) filter (where ${users.role} = 'admin')`.mapWith(Number),
      newLast7Days: sql<number>`count(*) filter (where ${gt(users.createdAt, since)})`.mapWith(Number),
    })
    .from(users);
}

async function userStats() {
  const db = getDb();
  const [[row], [google]] = await Promise.all([
    userCountsQuery(new Date(Date.now() - 7 * DAY_MS)),
    db
      .select({ count: sql<number>`count(distinct ${oauthAccounts.userId})`.mapWith(Number) })
      .from(oauthAccounts)
      .where(eq(oauthAccounts.provider, 'google')),
  ]);
  return {
    total: row?.total ?? 0,
    verified: row?.verified ?? 0,
    admins: row?.admins ?? 0,
    google: google?.count ?? 0,
    newLast7Days: row?.newLast7Days ?? 0,
  };
}

async function postStats() {
  // Posts have no createdAt; an ObjectId starts with its creation time.
  const weekAgo = mongoose.Types.ObjectId.createFromTime(Math.floor((Date.now() - 7 * DAY_MS) / 1000));
  const [total, withoutOwner, newLast7Days, topAuthors] = await Promise.all([
    Post.countDocuments(),
    Post.countDocuments({ $or: [{ authorId: { $exists: false } }, { authorId: null }, { authorId: '' }] }),
    Post.countDocuments({ _id: { $gte: weekAgo } }),
    Post.aggregate<{ _id: string; count: number }>([
      { $group: { _id: '$author', count: { $sum: 1 } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: TOP },
    ]),
  ]);
  return { total, withoutOwner, newLast7Days, topAuthors: topAuthors.map(({ _id, count: c }) => ({ name: _id, count: c })) };
}

async function aiStats() {
  const config = getConfig();
  const { usage } = getAiDeps();
  const days = lastDays(7);
  const today = days[days.length - 1] ?? utcDay(new Date());
  const [counts, top] = await Promise.all([usage.countsOf(days), usage.top(userUsageKey(today, ''), TOP)]);

  const userIds = top.map((t) => t.key.slice(userUsageKey(today, '').length)).filter((id) => UUID.test(id));
  const names = userIds.length
    ? await getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  return {
    enabled: config.aiEnabled,
    configured: isAiConfigured(),
    provider: config.provider,
    model: config.model,
    dailyLimit: config.dailyLimit,
    userDailyLimit: config.userDailyLimit,
    usedToday: counts[today] ?? 0,
    cooldownSeconds: cooldownSecondsLeft(),
    last7Days: days.map((day) => ({ day, count: counts[day] ?? 0 })),
    topUsersToday: top.map(({ key, count: c }) => {
      const userId = key.slice(userUsageKey(today, '').length);
      return { userId, name: names.find((n) => n.id === userId)?.name ?? null, count: c };
    }),
  };
}

class AdminService {
  async stats() {
    const [usersPart, posts, chats, ai] = await Promise.all([userStats(), postStats(), getAiDeps().threads.count(), aiStats()]);
    return {
      users: usersPart,
      posts,
      chats: { total: chats },
      ai,
      features: { email: mailEnabled(), google: getGoogleClient() !== null },
    };
  }

  // Newest first; `q` matches part of the email or the name.
  async listUsers({ page, limit, q }: UsersQuery) {
    const db = getDb();
    const where: SQL | undefined = q ? or(ilike(users.email, containing(q)), ilike(users.name, containing(q))) : undefined;
    const [items, [totalRow]] = await Promise.all([
      db
        .select(adminUserColumns)
        .from(users)
        .where(where)
        .orderBy(desc(users.createdAt), desc(users.id))
        .limit(limit)
        .offset((page - 1) * limit),
      db.select({ total: count() }).from(users).where(where),
    ]);
    const total = totalRow?.total ?? 0;
    return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
  }

  // Changes another user's role. Taking the admin role away also ends their sessions, so it applies
  // within the access token's 15 minutes instead of lasting until their refresh token expires.
  async setRole(actorId: string, userId: string, role: Role): Promise<AdminUser> {
    if (actorId === userId) throw new HttpError(409, 'You cannot change your own role');
    if (!UUID.test(userId)) throw new HttpError(404, 'User not found');
    const db = getDb();
    return db.transaction(async (tx) => {
      const [updated] = await tx.update(users).set({ role }).where(eq(users.id, userId)).returning({ id: users.id });
      if (!updated) throw new HttpError(404, 'User not found');
      if (role !== 'admin') await tx.delete(refreshTokens).where(eq(refreshTokens.userId, userId));
      const [user] = await tx.select(adminUserColumns).from(users).where(eq(users.id, userId));
      if (!user) throw new HttpError(404, 'User not found');
      return user;
    });
  }
}

export default new AdminService();

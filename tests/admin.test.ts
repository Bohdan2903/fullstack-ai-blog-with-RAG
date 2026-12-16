// The admin page API: only admins get in; stats from PostgreSQL (PGlite with the real migrations),
// stubbed post queries and the in-memory AI usage and chats; the users list and role changes.
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { eq } from 'drizzle-orm';
import Post from '../src/modules/posts/post.model.ts';
import { MemoryUsageRepo } from '../src/modules/ai/repos/usageRepo.ts';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { oauthAccounts, users } from '../src/modules/auth/db/schema.ts';
import AuthService from '../src/modules/auth/auth.service.ts';
import { userCountsQuery } from '../src/modules/admin/admin.service.ts';
import { baseEnv, startApp, startDb, postJson, readJson, tokenFor, type TestApp } from './fakes.ts';

interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: string;
  emailVerified: boolean;
  hasPassword: boolean;
  google: boolean;
}

let db: Awaited<ReturnType<typeof startDb>>;
let app: TestApp;
let restoreEnv: () => void;
let usage: MemoryUsageRepo;
let threads: MemoryThreadsRepo;

before(async () => {
  db = await startDb();
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  restoreEnv = baseEnv({ AUTH_RATE_LIMIT_PER_MINUTE: 0, AI_DAILY_LIMIT: 100, AI_USER_DAILY_LIMIT: 20 });
  await db.reset();
  usage = new MemoryUsageRepo();
  threads = new MemoryThreadsRepo();
  app = await startApp({ usage, threads });
});
afterEach(async () => {
  await app.close();
  restoreEnv();
});

// Registers a user and returns their id; `admin` also gives the role and a token that carries it.
async function user(name: string, { admin = false } = {}) {
  const email = `${name.toLowerCase()}@example.com`;
  const res = await postJson(app.url, '/api/auth/register', 'POST', { email, password: 'long enough', name });
  const { id } = (await readJson<{ user: { id: string } }>(res)).user;
  if (admin) await AuthService.setRole(email, 'admin');
  return { id, email, token: await tokenFor({ id, name, role: admin ? 'admin' : 'user', verified: false }) };
}

const get = (path: string, token?: string) => postJson(app.url, `/api/admin${path}`, 'GET', undefined, token);

function stubPosts(t: TestContext) {
  const counts = [40, 6, 5]; // total, without owner, new in 7 days (in call order)
  t.mock.method(Post, 'countDocuments', async () => counts.shift() ?? 0);
  t.mock.method(Post, 'aggregate', async () => [
    { _id: 'Ann', count: 7 },
    { _id: 'Bob', count: 2 },
  ]);
}

describe('admin access', () => {
  test('anonymous 401, a user 403, an admin 200', async () => {
    const plain = await user('Plain');
    const admin = await user('Root', { admin: true });
    assert.equal((await get('/stats')).status, 401);
    const forbidden = await get('/users', plain.token);
    assert.equal(forbidden.status, 403);
    assert.deepEqual(await readJson(forbidden), { message: 'You do not have permission to do this' });
    assert.equal((await get('/users', admin.token)).status, 200);
  });

  test('a demoted admin is refused at once, although their access token still says admin', async () => {
    const admin = await user('Root', { admin: true });
    assert.equal((await get('/users', admin.token)).status, 200);
    await AuthService.setRole(admin.email, 'user');
    assert.equal((await get('/users', admin.token)).status, 403);
  });
});

describe('stats', () => {
  test('users, posts, chats and AI usage in one response', async (t) => {
    stubPosts(t);
    const admin = await user('Root', { admin: true });
    const ann = await user('Ann');
    await user('Bob');
    await db.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, ann.id));
    await db.db.insert(oauthAccounts).values({ provider: 'google', providerUserId: 'g-1', userId: ann.id });
    await threads.recordTurn(ann.id, 'chat-1', { question: 'Hi?', answer: 'Hello.' });

    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);
    usage.counts.set(today, 5).set(yesterday, 2);
    usage.counts.set(`${today}:user:${ann.id}`, 4).set(`${today}:user:${admin.id}`, 1);
    usage.counts.set(`${today}:user:00000000-0000-4000-8000-000000000000`, 2); // a deleted user

    const res = await get('/stats', admin.token);
    assert.equal(res.status, 200);
    const stats = await readJson<{
      users: Record<string, number>;
      posts: Record<string, unknown>;
      chats: { total: number };
      ai: { usedToday: number; dailyLimit: number; last7Days: { day: string; count: number }[]; topUsersToday: unknown[] };
      features: Record<string, boolean>;
    }>(res);
    assert.deepEqual(stats.users, { total: 3, verified: 1, admins: 1, google: 1, newLast7Days: 3 });
    assert.deepEqual(stats.posts, { total: 40, withoutOwner: 6, newLast7Days: 5, topAuthors: [{ name: 'Ann', count: 7 }, { name: 'Bob', count: 2 }] });
    assert.deepEqual(stats.chats, { total: 1 });
    assert.equal(stats.ai.usedToday, 5);
    assert.equal(stats.ai.dailyLimit, 100);
    assert.deepEqual(stats.ai.last7Days.map((d) => d.count), [0, 0, 0, 0, 0, 2, 5], 'seven days, oldest first, zeros included');
    assert.equal(stats.ai.last7Days.at(-1)?.day, today);
    assert.deepEqual(stats.ai.topUsersToday, [
      { userId: ann.id, name: 'Ann', count: 4 },
      { userId: '00000000-0000-4000-8000-000000000000', name: null, count: 2 },
      { userId: admin.id, name: 'Root', count: 1 },
    ]);
    assert.deepEqual(stats.features, { email: true, google: false });
  });

  // PGlite accepts a Date parameter, production's postgres.js does not (500 on /stats): every
  // parameter must reach the driver already encoded.
  test('the user counts query sends no Date objects to the driver', () => {
    const { params } = userCountsQuery(new Date('2026-12-09T00:00:00Z')).toSQL();
    assert.deepEqual(params, ['2026-12-09T00:00:00.000Z']);
  });
});

test('GET /api/health runs a real query on PostgreSQL (here PGlite); MongoDB is not connected in tests', async () => {
  const res = await fetch(`${app.url}/api/health`);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { status: 'unavailable', mongo: 'down', postgres: 'up' });
});

describe('users and roles', () => {
  test('the list: newest first, paged, searchable, never the password hash', async () => {
    const admin = await user('Root', { admin: true });
    await user('Ann');
    await user('Bob');
    const page = await readJson<{ items: AdminUser[]; total: number; pages: number }>(await get('/users?limit=2', admin.token));
    assert.equal(page.total, 3);
    assert.equal(page.pages, 2);
    assert.deepEqual(page.items.map((u) => u.name), ['Bob', 'Ann']);
    assert.deepEqual(Object.keys(page.items[0] ?? {}).sort(), ['createdAt', 'email', 'emailVerified', 'google', 'hasPassword', 'id', 'name', 'role']);
    assert.equal(page.items[0]?.hasPassword, true);

    const found = await readJson<{ items: AdminUser[] }>(await get('/users?q=ANN', admin.token));
    assert.deepEqual(found.items.map((u) => u.email), ['ann@example.com']);
    const literal = await readJson<{ total: number }>(await get(`/users?q=${encodeURIComponent('%')}`, admin.token));
    assert.equal(literal.total, 0, '% is matched literally');
    const bad = await get('/users?limit=500', admin.token);
    assert.equal(bad.status, 400);
    assert.deepEqual((await readJson<{ errors: unknown[] }>(bad)).errors, [{ field: 'limit', message: 'limit must be between 1 and 100' }]);
  });

  test('promote and demote another user; demoting ends their sessions; not your own role; 404 and 400', async () => {
    const admin = await user('Root', { admin: true });
    const ann = await user('Ann');
    const set = (id: string, role: unknown) => postJson(app.url, `/api/admin/users/${id}/role`, 'PATCH', { role }, admin.token);

    const promoted = await set(ann.id, 'admin');
    assert.equal(promoted.status, 200);
    assert.equal((await readJson<AdminUser>(promoted)).role, 'admin');

    const login = await postJson(app.url, '/api/auth/login', 'POST', { email: ann.email, password: 'long enough' });
    const cookie = (login.headers.getSetCookie().find((c) => c.startsWith('refresh_token=')) ?? '').split(';')[0] ?? '';
    assert.equal((await set(ann.id, 'user')).status, 200);
    const refreshed = await fetch(`${app.url}/api/auth/refresh`, { method: 'POST', headers: { cookie } });
    assert.equal(refreshed.status, 401, "the demoted user's session ended");

    const self = await set(admin.id, 'user');
    assert.equal(self.status, 409);
    assert.deepEqual(await readJson(self), { message: 'You cannot change your own role' });
    assert.equal((await set('00000000-0000-4000-8000-000000000000', 'admin')).status, 404);
    assert.equal((await set('not-a-uuid', 'admin')).status, 404);
    assert.equal((await set(ann.id, 'superuser')).status, 400);
  });
});

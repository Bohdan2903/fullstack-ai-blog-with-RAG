// Registration, login, token refresh and logout against an in-memory PostgreSQL (PGlite) with the
// real migrations, plus the access-token checks of requireAuth.
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { eq } from 'drizzle-orm';
import { refreshTokens, users } from '../src/modules/auth/db/schema.ts';
import AuthService from '../src/modules/auth/auth.service.ts';
import { hashRefreshToken } from '../src/modules/auth/tokens.ts';
import { baseEnv, startApp, startDb, postJson, readJson, tokenFor, ALICE, type TestApp } from './fakes.ts';

interface AuthBody {
  accessToken: string;
  user: { id: string; email: string; name: string; role: string; emailVerified: boolean };
}
interface ErrorBody {
  message: string;
  errors?: { field: string; message: string }[];
}

let db: Awaited<ReturnType<typeof startDb>>;
let app: TestApp;
let restoreEnv: () => void;

before(async () => {
  db = await startDb();
});
after(async () => {
  await db.close();
});
beforeEach(async () => {
  restoreEnv = baseEnv();
  await db.reset();
  app = await startApp();
});
afterEach(async () => {
  await app.close();
  restoreEnv();
});

const ANN = { email: 'Ann@Example.com', password: 'correct horse', name: '  Ann  ' };

const register = (body: unknown) => postJson(app.url, '/api/auth/register', 'POST', body);
const login = (body: unknown) => postJson(app.url, '/api/auth/login', 'POST', body);
const me = (token?: string) => postJson(app.url, '/api/auth/me', 'GET', undefined, token);

// The refresh cookie as the browser would send it back.
function refreshCookie(res: Response): string {
  const header = res.headers.getSetCookie().find((c) => c.startsWith('refresh_token='));
  assert.ok(header, 'a refresh_token cookie is set');
  return header.split(';')[0] ?? '';
}
const refresh = (cookie?: string) =>
  fetch(`${app.url}/api/auth/refresh`, { method: 'POST', headers: cookie ? { cookie } : {} });

describe('register and login', () => {
  test('register: 201 with a working access token, role "user" even if asked for admin, a locked-down cookie', async () => {
    const res = await register({ ...ANN, role: 'admin' });
    assert.equal(res.status, 201);
    const body = await readJson<AuthBody>(res);
    assert.deepEqual({ ...body.user, id: '-' }, { id: '-', email: 'ann@example.com', name: 'Ann', role: 'user', emailVerified: false });

    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('refresh_token=')) ?? '';
    for (const flag of [/HttpOnly/i, /Secure/i, /SameSite=Strict/i, /Path=\/api\/auth/i]) assert.match(cookie, flag);

    const profile = await me(body.accessToken);
    assert.equal(profile.status, 200);
    assert.equal((await readJson<AuthBody['user']>(profile)).email, 'ann@example.com');

    const [row] = await db.db.select().from(users).where(eq(users.email, 'ann@example.com'));
    assert.match(row?.passwordHash ?? '', /^\$2[aby]\$/, 'only a bcrypt hash is stored');
    assert.equal(JSON.stringify(body).includes('passwordHash'), false);
  });

  test('validation: empty or bad fields are 400 with a message per field', async () => {
    const empty = await register({ email: ' ', password: '', name: '' });
    assert.equal(empty.status, 400);
    const body = await readJson<ErrorBody>(empty);
    assert.equal(body.message, 'Invalid request body');
    assert.deepEqual(body.errors?.map((e) => e.field).sort(), ['email', 'name', 'password']);

    const bad = await readJson<ErrorBody>(await register({ email: 'not-an-email', password: 'short', name: 'x'.repeat(51) }));
    assert.deepEqual(
      Object.fromEntries((bad.errors ?? []).map((e) => [e.field, e.message])),
      {
        email: 'Enter a valid email address',
        password: 'Password must be at least 8 characters',
        name: 'Name must be at most 50 characters',
      },
    );
    assert.equal((await register({ ...ANN, password: 'я'.repeat(37) })).status, 400, 'over 72 bytes');
    assert.equal((await login({ email: 'ann@example.com' })).status, 400);
  });

  test('an email can be registered once, whatever its case: 409', async () => {
    assert.equal((await register(ANN)).status, 201);
    const again = await register({ ...ANN, email: 'ANN@example.COM' });
    assert.equal(again.status, 409);
    assert.match((await readJson<ErrorBody>(again)).message, /already exists/);
  });

  test('login: 200 with the right password; a wrong password and an unknown email get the same 401', async () => {
    await register(ANN);
    const ok = await login({ email: 'ann@example.com', password: ANN.password });
    assert.equal(ok.status, 200);
    assert.ok((await readJson<AuthBody>(ok)).accessToken);

    const wrong = await login({ email: 'ann@example.com', password: 'wrong password' });
    const unknown = await login({ email: 'nobody@example.com', password: ANN.password });
    assert.deepEqual([wrong.status, unknown.status], [401, 401]);
    assert.deepEqual(await readJson<ErrorBody>(wrong), await readJson<ErrorBody>(unknown));
  });

  test('register and login share a per-IP rate limit; page-load refreshes do not use it up', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AUTH_RATE_LIMIT_PER_MINUTE: 2 });
    for (let i = 0; i < 5; i++) assert.equal((await refresh()).status, 401, 'refresh has its own budget');
    await login({ email: 'a@b.co', password: 'x' });
    await login({ email: 'a@b.co', password: 'x' });
    const third = await register(ANN);
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) > 0);
  });
});

describe('refresh and logout', () => {
  test('refresh rotates the token: the new one works, the old one is refused and its cookie cleared', async () => {
    const first = refreshCookie(await register(ANN));
    const rotated = await refresh(first);
    assert.equal(rotated.status, 200);
    const second = refreshCookie(rotated);
    assert.notEqual(second, first);

    const reused = await refresh(first);
    assert.equal(reused.status, 401);
    assert.match(reused.headers.getSetCookie().join(), /refresh_token=;/, 'the cookie is cleared');
    assert.equal((await refresh(second)).status, 200);
    assert.equal((await refresh()).status, 401, 'no cookie');
  });

  test('logout revokes the refresh token; a role change applies on the next refresh', async () => {
    const res = await register(ANN);
    const cookie = refreshCookie(res);
    await AuthService.setRole('ann@example.com', 'admin');
    const refreshed = await refresh(cookie);
    assert.equal((await readJson<AuthBody>(refreshed)).user.role, 'admin');

    const out = await fetch(`${app.url}/api/auth/logout`, { method: 'POST', headers: { cookie: refreshCookie(refreshed) } });
    assert.equal(out.status, 204);
    assert.equal((await refresh(refreshCookie(refreshed))).status, 401);
  });
});

describe('access tokens', () => {
  test('missing, tampered, expired or wrongly signed tokens are 401', async () => {
    assert.equal((await me()).status, 401);
    const valid = await tokenFor(ALICE);
    assert.equal((await me(`${valid.slice(0, -2)}xx`)).status, 401, 'tampered signature');

    const key = new TextEncoder().encode(process.env.JWT_SECRET);
    const expired = await new SignJWT({ role: 'user', name: 'Alice' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(ALICE.id)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(key);
    assert.equal((await me(expired)).status, 401, 'expired');

    const otherKey = await new SignJWT({ role: 'admin', name: 'Mallory' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(ALICE.id)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('another-secret-that-is-at-least-32-chars!'));
    assert.equal((await me(otherKey)).status, 401, 'signed with another key');

    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: ALICE.id, role: 'admin', name: 'x' })).toString('base64url')}.`;
    assert.equal((await me(none)).status, 401, 'alg none');
  });
});

describe('refresh token reuse', () => {
  test('two tabs refreshing at once: the late one is refused, nothing is revoked', async () => {
    const first = refreshCookie(await register(ANN));
    const rotated = await refresh(first);
    assert.equal(rotated.status, 200);
    assert.equal((await refresh(first)).status, 401, 'a token works once');
    assert.equal((await refresh(refreshCookie(rotated))).status, 200, 'the newer token still works');
  });

  test('a copied token used later revokes the whole login; logout ends the login everywhere', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const first = refreshCookie(await register(ANN));
    const second = refreshCookie(await refresh(first));
    const third = refreshCookie(await refresh(second));
    // A minute later, someone presents the first token again.
    const firstHash = hashRefreshToken(decodeURIComponent(first.slice('refresh_token='.length)));
    await db.db.update(refreshTokens).set({ usedAt: new Date(Date.now() - 60_000) }).where(eq(refreshTokens.tokenHash, firstHash));
    assert.equal((await refresh(first)).status, 401);
    assert.equal((await refresh(third)).status, 401, "the owner's current token is revoked too");
    assert.ok(warn.mock.calls.some((c) => String(c.arguments[0]).includes('refresh token was presented again')));

    // Another login is a separate family: unaffected by the revocation, ended by its own logout.
    const other = refreshCookie(await login(ANN));
    const otherNext = refreshCookie(await refresh(other));
    const out = await fetch(`${app.url}/api/auth/logout`, { method: 'POST', headers: { cookie: otherNext } });
    assert.ok(out.status < 300);
    assert.deepEqual(await db.db.select().from(refreshTokens), [], 'no token of either login is left');
  });
});

describe('login attempts per account', () => {
  test('counted per email from any IP; the same 429 for an unknown email; other emails unaffected', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AUTH_RATE_LIMIT_PER_MINUTE: 0, LOGIN_ATTEMPTS_PER_ACCOUNT: 2 });
    await register(ANN);
    const wrong = { email: ANN.email, password: 'wrong password' };
    assert.equal((await login(wrong)).status, 401);
    assert.equal((await login(wrong)).status, 401);
    const locked = await login(ANN);
    assert.equal(locked.status, 429, 'even the right password waits');
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    const lockedBody = await readJson<ErrorBody>(locked);
    assert.match(lockedBody.message, /Too many login attempts for this account/);

    const ghost = { email: 'nobody@example.com', password: 'whatever pass' };
    await login(ghost);
    await login(ghost);
    const ghostLocked = await login(ghost);
    assert.equal(ghostLocked.status, 429);
    assert.deepEqual(await readJson(ghostLocked), lockedBody, 'no hint about which emails exist');

    await register({ email: 'bob@example.com', password: 'bob password', name: 'Bob' });
    assert.equal((await login({ email: 'bob@example.com', password: 'bob password' })).status, 200);
  });
});

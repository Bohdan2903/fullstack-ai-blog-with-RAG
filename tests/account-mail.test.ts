// Mail links: email verification and password reset, against an in-memory PostgreSQL (PGlite) with
// the real migrations. Mails go to a MemoryMailer; nothing is sent.
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { emailTokens } from '../src/modules/auth/db/schema.ts';
import type { MailMessage } from '../src/shared/mail/mailer.ts';
import { setMailer } from '../src/shared/mail/mailer.ts';
import { baseEnv, startApp, startDb, postJson, readJson, type TestApp } from './fakes.ts';

interface AuthBody {
  accessToken: string;
  user: { id: string; email: string; emailVerified: boolean };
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
  restoreEnv = baseEnv({ APP_URL: 'https://blog.test' });
  await db.reset();
  app = await startApp();
});
afterEach(async () => {
  await app.close();
  restoreEnv();
});

const ANN = { email: 'ann@example.com', password: 'correct horse', name: 'Ann' };
const post = (path: string, body?: unknown, token?: string) => postJson(app.url, `/api/auth${path}`, 'POST', body, token);

// The token from the link in a mail, checking the link points at the app's page.
function tokenIn(mail: MailMessage, page: string): string {
  const match = mail.text.match(new RegExp(`https://blog\\.test/${page}\\?token=([A-Za-z0-9_-]+)`));
  assert.ok(match?.[1], `a ${page} link in:\n${mail.text}`);
  return match[1];
}

async function registerAnn(): Promise<{ body: AuthBody; mail: MailMessage }> {
  const mail = app.mailer.next();
  const res = await post('/register', ANN);
  assert.equal(res.status, 201);
  return { body: await readJson<AuthBody>(res), mail: await mail };
}

describe('email verification', () => {
  test('sign-up mails a link; the link verifies once; the token is stored only as a hash', async () => {
    const { body, mail } = await registerAnn();
    assert.equal(body.user.emailVerified, false);
    assert.equal(mail.to, 'ann@example.com');
    const token = tokenIn(mail, 'verify-email');
    const [row] = await db.db.select().from(emailTokens);
    assert.notEqual(row?.tokenHash, token);

    const ok = await post('/verify-email', { token });
    assert.equal(ok.status, 200);
    assert.equal((await readJson<AuthBody>(ok)).user.emailVerified, true);
    const me = await readJson<AuthBody['user']>(await postJson(app.url, '/api/auth/me', 'GET', undefined, body.accessToken));
    assert.equal(me.emailVerified, true);

    const again = await post('/verify-email', { token });
    assert.equal(again.status, 400);
    assert.deepEqual(await readJson(again), { message: 'This link is invalid or has expired' });
  });

  test('expired, unknown and reset tokens do not verify', async () => {
    const { mail } = await registerAnn();
    const token = tokenIn(mail, 'verify-email');
    await db.db.update(emailTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    assert.equal((await post('/verify-email', { token })).status, 400, 'expired');
    assert.equal((await post('/verify-email', { token: 'made-up' })).status, 400, 'unknown');
    assert.equal((await post('/verify-email', {})).status, 400, 'missing');

    await db.db.delete(emailTokens);
    const reset = app.mailer.next();
    await post('/forgot-password', { email: ANN.email });
    assert.equal((await post('/verify-email', { token: tokenIn(await reset, 'reset-password') })).status, 400, 'a reset link');
  });

  test('resend: needs a login, at most once a minute, replaces the old link; 409 once verified', async () => {
    const { body, mail } = await registerAnn();
    assert.equal((await post('/resend-verification')).status, 401);
    const tooSoon = await post('/resend-verification', undefined, body.accessToken);
    assert.equal(tooSoon.status, 429);

    await db.db.update(emailTokens).set({ createdAt: new Date(Date.now() - 2 * 60 * 1000) });
    const next = app.mailer.next();
    assert.equal((await post('/resend-verification', undefined, body.accessToken)).status, 202);
    const fresh = tokenIn(await next, 'verify-email');
    assert.equal((await post('/verify-email', { token: tokenIn(mail, 'verify-email') })).status, 400, 'the first link is replaced');
    assert.equal((await post('/verify-email', { token: fresh })).status, 200);
    assert.equal((await post('/resend-verification', undefined, body.accessToken)).status, 409);
  });
});

describe('password reset', () => {
  test('forgot-password: the same 202 for an unknown email, and no mail for it', async () => {
    await registerAnn();
    const known = await post('/forgot-password', { email: 'ANN@example.com' });
    const unknown = await post('/forgot-password', { email: 'nobody@example.com' });
    assert.deepEqual([known.status, unknown.status], [202, 202]);
    assert.deepEqual(await readJson(known), await readJson(unknown));
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(app.mailer.sent.map((m) => [m.to, m.subject]), [
      ['ann@example.com', 'Confirm your email'],
      ['ann@example.com', 'Reset your password'],
    ]);
  });

  test('reset: the new password works, the old one does not, every session ends, the email counts as verified', async () => {
    await registerAnn();
    const login = await post('/login', { email: ANN.email, password: ANN.password });
    const cookie = (login.headers.getSetCookie().find((c) => c.startsWith('refresh_token=')) ?? '').split(';')[0] ?? '';
    const mail = app.mailer.next();
    await post('/forgot-password', { email: ANN.email });
    const token = tokenIn(await mail, 'reset-password');

    assert.equal((await post('/reset-password', { token, password: 'short' })).status, 400, 'password rules apply');
    assert.equal((await post('/reset-password', { token, password: 'a brand new password' })).status, 204);
    assert.equal((await post('/reset-password', { token, password: 'another new password' })).status, 400, 'single use');

    assert.equal((await post('/login', ANN)).status, 401, 'old password');
    const fresh = await post('/login', { email: ANN.email, password: 'a brand new password' });
    assert.equal(fresh.status, 200);
    assert.equal((await readJson<AuthBody>(fresh)).user.emailVerified, true);
    const refreshed = await fetch(`${app.url}/api/auth/refresh`, { method: 'POST', headers: { cookie } });
    assert.equal(refreshed.status, 401, 'the old session is gone');
  });

  test('mails carry no user-written text, and the app-wide daily cap skips mails over it', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ APP_URL: 'https://blog.test', MAIL_DAILY_LIMIT: 1 });
    const first = app.mailer.next();
    assert.equal((await post('/register', { ...ANN, name: 'Buy cheap pills at spam.example' })).status, 201);
    assert.doesNotMatch((await first).text, /spam\.example/);
    assert.equal((await post('/register', { ...ANN, email: 'bob@example.com' })).status, 201);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(app.mailer.sent.length, 1, 'the second mail is over the cap');
  });

  test('without mail on a production server: 503, and sign-up still works', async () => {
    setMailer(null);
    assert.equal((await post('/forgot-password', { email: ANN.email })).status, 503);
    assert.equal((await post('/register', ANN)).status, 201);
    assert.deepEqual(await readJson(await postJson(app.url, '/api/auth/options', 'GET')), { google: false, email: false });
    assert.equal((await db.db.select().from(emailTokens).where(eq(emailTokens.purpose, 'verify'))).length, 0);
  });
});

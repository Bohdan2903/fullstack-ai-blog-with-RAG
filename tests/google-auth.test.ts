// Google sign-in end to end without Google: the real client code (authorization URL, code exchange,
// ID token checks) runs against a fake token endpoint and a local key set. Users live in an
// in-memory PostgreSQL (PGlite) with the real migrations.
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { oauthAccounts, users } from '../src/modules/auth/db/schema.ts';
import { createGoogleClient, setGoogleClient } from '../src/modules/auth/google.ts';
import { baseEnv, startApp, startDb, postJson, readJson, type TestApp } from './fakes.ts';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] });

interface Claims {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  aud?: string;
  iss?: string;
  nonce?: string;
}

// What the fake token endpoint returns for the next exchange: the ID token claims, or a status.
let nextClaims: Claims = {};
let tokenRequests: URLSearchParams[] = [];

const fakeTokenEndpoint: typeof fetch = async (_url, init) => {
  const body = new URLSearchParams(String(init?.body));
  tokenRequests.push(body);
  const { aud = CLIENT_ID, iss = 'https://accounts.google.com', ...claims } = nextClaims;
  const idToken = await new SignJWT({ ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
  return Response.json({ id_token: idToken });
};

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
  // Every sign-in is two requests under the login rate limit; the limit has its own tests.
  restoreEnv = baseEnv({ AUTH_RATE_LIMIT_PER_MINUTE: 0 });
  await db.reset();
  tokenRequests = [];
  setGoogleClient(
    createGoogleClient({
      clientId: CLIENT_ID,
      clientSecret: 'test-secret',
      redirectUri: 'http://localhost:5173/api/auth/google/callback',
      fetchFn: fakeTokenEndpoint,
      keys,
    }),
  );
  app = await startApp();
});
afterEach(async () => {
  setGoogleClient(undefined);
  await app.close();
  restoreEnv();
});

const cookiePair = (res: Response, name: string) =>
  (res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? '').split(';')[0] ?? '';

// Runs the whole sign-in as a browser would; `claims` is what Google says about the account (the
// nonce is filled in from the authorization URL unless the test overrides it).
async function signIn(claims: Claims, { returnTo = '/posts/new', tamperState = false } = {}) {
  const start = await fetch(`${app.url}/api/auth/google?returnTo=${encodeURIComponent(returnTo)}`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const google = new URL(start.headers.get('location') ?? '');
  const flowCookie = cookiePair(start, 'oauth_google');
  const state = google.searchParams.get('state') ?? '';
  nextClaims = { nonce: google.searchParams.get('nonce') ?? '', ...claims };
  const callback = await fetch(
    `${app.url}/api/auth/google/callback?code=the-code&state=${tamperState ? 'forged' : state}`,
    { redirect: 'manual', headers: { cookie: flowCookie } },
  );
  return { start, google, flowCookie, callback, location: callback.headers.get('location'), refresh: cookiePair(callback, 'refresh_token') };
}

async function sessionUser(refreshCookie: string) {
  const res = await fetch(`${app.url}/api/auth/refresh`, { method: 'POST', headers: { cookie: refreshCookie } });
  assert.equal(res.status, 200);
  return (await readJson<{ user: { id: string; email: string; name: string; emailVerified: boolean } }>(res)).user;
}

const GOOGLE_ANN = { sub: 'google-123', email: 'Ann@Gmail.com', email_verified: true, name: 'Ann Lee' };

describe('Google sign-in', () => {
  test('the redirect to Google carries state, nonce and a PKCE challenge; the cookie is Lax and scoped', async () => {
    const { google, start } = await signIn(GOOGLE_ANN);
    assert.equal(google.origin + google.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    for (const p of ['client_id', 'redirect_uri', 'state', 'nonce', 'code_challenge']) assert.ok(google.searchParams.get(p), p);
    assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(google.searchParams.get('scope'), 'openid email profile');
    const cookie = start.headers.getSetCookie().find((c) => c.startsWith('oauth_google=')) ?? '';
    for (const flag of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i, /Path=\/api\/auth\/google/i]) assert.match(cookie, flag);
    // The exchange sent the verifier that matches the challenge, and the client secret.
    const [request] = tokenRequests;
    assert.equal(request?.get('code'), 'the-code');
    assert.equal(request?.get('client_secret'), 'test-secret');
    const { createHash } = await import('node:crypto');
    assert.equal(createHash('sha256').update(request?.get('code_verifier') ?? '').digest('base64url'), google.searchParams.get('code_challenge'));
  });

  test('a new Google user: created with a verified email and no password, logged in, sent back to returnTo', async () => {
    const { location, refresh } = await signIn(GOOGLE_ANN);
    assert.equal(location, '/posts/new');
    const user = await sessionUser(refresh);
    assert.deepEqual([user.email, user.name, user.emailVerified], ['ann@gmail.com', 'Ann Lee', true]);
    const [row] = await db.db.select().from(users).where(eq(users.id, user.id));
    assert.equal(row?.passwordHash, null);
    const login = await postJson(app.url, '/api/auth/login', 'POST', { email: 'ann@gmail.com', password: 'anything at all' });
    assert.equal(login.status, 401, 'no password login for a Google-only user');

    const second = await signIn(GOOGLE_ANN, { returnTo: '//evil.example' });
    assert.equal(second.location, '/', 'returnTo must be a path on this site');
    assert.equal((await sessionUser(second.refresh)).id, user.id, 'the same account next time');
  });

  test('links a verified existing account and keeps its password', async () => {
    const reg = await postJson(app.url, '/api/auth/register', 'POST', { email: 'ann@gmail.com', password: 'my own password', name: 'Ann' });
    const { id } = (await readJson<{ user: { id: string } }>(reg)).user;
    await db.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, id));
    const { refresh } = await signIn(GOOGLE_ANN);
    assert.equal((await sessionUser(refresh)).id, id);
    assert.equal((await postJson(app.url, '/api/auth/login', 'POST', { email: 'ann@gmail.com', password: 'my own password' })).status, 200);
  });

  test("an unverified account with the same email: linked, but the squatter's password and sessions are gone", async () => {
    const reg = await postJson(app.url, '/api/auth/register', 'POST', { email: 'ann@gmail.com', password: 'squatter password', name: 'Not Ann' });
    const squatterSession = cookiePair(reg, 'refresh_token');
    const { refresh } = await signIn(GOOGLE_ANN);
    const user = await sessionUser(refresh);
    assert.equal(user.emailVerified, true);
    assert.equal((await postJson(app.url, '/api/auth/login', 'POST', { email: 'ann@gmail.com', password: 'squatter password' })).status, 401);
    const old = await fetch(`${app.url}/api/auth/refresh`, { method: 'POST', headers: { cookie: squatterSession } });
    assert.equal(old.status, 401);
  });

  test('refused: forged state, wrong audience or nonce, an unverified Google email, Google not configured', async () => {
    const forged = await signIn(GOOGLE_ANN, { tamperState: true });
    assert.equal(forged.location, '/login?error=google');
    assert.equal(tokenRequests.length, 0, 'no code exchange without a matching state');

    assert.equal((await signIn({ ...GOOGLE_ANN, aud: 'someone-else' })).location, '/login?error=google');
    assert.equal((await signIn({ ...GOOGLE_ANN, nonce: 'replayed' })).location, '/login?error=google');
    assert.equal((await signIn({ ...GOOGLE_ANN, iss: 'https://evil.example' })).location, '/login?error=google');

    await postJson(app.url, '/api/auth/register', 'POST', { email: 'ann@gmail.com', password: 'my own password', name: 'Ann' });
    const unverified = await signIn({ ...GOOGLE_ANN, email_verified: false });
    assert.equal(unverified.location, '/login?error=google');
    assert.equal(unverified.refresh, '');
    assert.equal((await db.db.select().from(oauthAccounts)).length, 0);

    setGoogleClient(undefined);
    const off = await fetch(`${app.url}/api/auth/google`, { redirect: 'manual' });
    assert.equal(off.headers.get('location'), '/login?error=google_unavailable');
    assert.deepEqual(await readJson(await postJson(app.url, '/api/auth/options', 'GET')), { google: false, email: true });
  });
});

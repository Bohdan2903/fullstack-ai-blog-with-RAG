// How the API answers and logs errors that are not a route's own: a database that cannot be
// reached, query failures that would log user data, malformed bodies, missing or bad tokens.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { connectPglite } from '../src/modules/auth/db/client.ts';
import { setDb } from '../src/modules/auth/db/index.ts';
import { users } from '../src/modules/auth/db/schema.ts';
import { describeError, isDatabaseUnavailable } from '../src/shared/http/errorLog.ts';
import { baseEnv, startApp, postJson, readJson, tokenFor, type TestApp } from './fakes.ts';

let app: TestApp;
let restoreEnv: () => void;

beforeEach(async () => {
  restoreEnv = baseEnv();
  app = await startApp();
});
afterEach(async () => {
  await app.close();
  restoreEnv();
});

describe('error logs and database outages', () => {
  test('a failed query is logged without its parameters (no email or password hash in the logs)', async () => {
    const { db, close } = await connectPglite();
    const row = { email: 'ann@example.com', name: 'Ann', passwordHash: '$2b$04$secret-hash', role: 'user' as const };
    await db.insert(users).values(row);
    const err = await db.insert(users).values(row).then(
      () => assert.fail('a duplicate email must fail'),
      (e: unknown) => e,
    );
    await close();
    assert.match(String((err as Error).message), /secret-hash/, 'Drizzle puts the parameters in its message');
    const line = describeError(err);
    assert.doesNotMatch(line, /secret-hash|ann@example\.com/);
    assert.match(line, /users_email_unique.*\[23505\]/, 'the database error and its code stay');
  });

  test('an unreachable database is a 503 with Retry-After; the log line carries the route, not the data', async (t) => {
    const refused = Object.assign(new Error('Failed query: select ...\nparams: ann@example.com'), {
      cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }),
    });
    assert.equal(isDatabaseUnavailable(refused), true);
    assert.equal(isDatabaseUnavailable(new Error('boom')), false);

    const failing = { transaction: () => Promise.reject(refused), select: () => { throw refused; } };
    setDb({ db: failing as never, close: async () => {} });
    t.after(() => setDb(undefined));
    const logged = t.mock.method(console, 'error', () => {});

    const res = await postJson(app.url, '/api/auth/login', 'POST', { email: 'ann@example.com', password: 'whatever' });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
    assert.deepEqual(await readJson(res), { message: 'The service is temporarily unavailable. Try again in a moment.' });
    const line = String(logged.mock.calls[0]?.arguments[0]);
    assert.match(line, /^\[error\] POST \/api\/auth\/login: .*ECONNREFUSED/);
    assert.doesNotMatch(line, /ann@example\.com/);
  });
});

describe('request errors', () => {
  test('bodies that are not a JSON object, broken JSON and oversized bodies get a clear 4xx', async () => {
    const send = (body: string) =>
      fetch(`${app.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const array = await send('["ann@example.com"]');
    assert.equal(array.status, 400);
    assert.deepEqual(await readJson(array), { message: 'The request body must be a JSON object' });
    assert.deepEqual(await readJson(await send('{"email": ')), { message: 'Invalid JSON body' });
    const big = await send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(600_000) }));
    assert.equal(big.status, 413);
    assert.deepEqual(await readJson(big), { message: 'Request body is too large' });
  });

  test('401 says in WWW-Authenticate whether the token was missing or invalid', async () => {
    const missing = await postJson(app.url, '/api/auth/me', 'GET');
    assert.equal(missing.headers.get('www-authenticate'), 'Bearer');
    const valid = await tokenFor();
    const bad = await postJson(app.url, '/api/auth/me', 'GET', undefined, `${valid}x`);
    assert.equal(bad.status, 401);
    assert.equal(bad.headers.get('www-authenticate'), 'Bearer error="invalid_token"');
  });
});

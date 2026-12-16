// Deployment hooks: the health endpoint used by Docker and deploy checks, and the TRUST_PROXY
// setting that makes req.ip the client behind a reverse proxy.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.ts';
import { setEnv } from './fakes.js';

async function getHealth(options) {
  const server = createApp(options).listen(0);
  await once(server, 'listening');
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('GET /api/health', () => {
  test('503 while the database is not connected (the default check, no MongoDB in tests)', async () => {
    const { status, body } = await getHealth();
    assert.equal(status, 503);
    assert.deepEqual(body, { status: 'unavailable', db: 'down' });
  });

  test('200 once the database is connected', async () => {
    const { status, body } = await getHealth({ isDbReady: () => true });
    assert.equal(status, 200);
    assert.deepEqual(body, { status: 'ok', db: 'up' });
  });
});

describe('TRUST_PROXY', () => {
  const trustProxyWith = (value) => {
    const restore = setEnv({ TRUST_PROXY: value });
    try {
      return createApp().get('trust proxy');
    } finally {
      restore();
    }
  };

  test('unset or empty keeps the Express default (X-Forwarded-For ignored)', () => {
    assert.equal(trustProxyWith(undefined), false);
    assert.equal(trustProxyWith(''), false);
  });

  test('a hop count, a boolean or an address list', () => {
    assert.equal(trustProxyWith('1'), 1);
    assert.equal(trustProxyWith('true'), true);
    assert.equal(trustProxyWith('false'), false);
    assert.equal(trustProxyWith('loopback, uniquelocal'), 'loopback, uniquelocal');
  });
});

// The shared counters behind the rate limits, the login limit and the mail cap
// (src/shared/http/counterStore.ts): they outlive an app restart when the store does, and a broken
// store lets requests through instead of locking everyone out.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryCounterStore, setCounterStore, type CounterStore } from '../src/shared/http/counterStore.ts';
import { baseEnv, memoryWorld, startApp, type TestApp } from './fakes.ts';

const world = () => memoryWorld([{ _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep.' }]);

let app: TestApp | undefined;
let restoreEnv: (() => void) | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  restoreEnv?.();
  setCounterStore(undefined);
});

const search = () => fetch(`${app!.url}/api/ai/search?q=cats`);

test('a restart (a deploy) does not reset the limits: the counts live in the store', async () => {
  restoreEnv = baseEnv({ AI_SEARCH_RATE_LIMIT_PER_MINUTE: 2 });
  // Like MongoDB in production: outside the process, so resetRateLimits() does not clear it.
  setCounterStore(new MemoryCounterStore());
  app = await startApp(await world());
  assert.equal((await search()).status, 200);
  assert.equal((await search()).status, 200);
  await app.close();
  app = await startApp(await world());
  assert.equal((await search()).status, 429);
});

test('a failing store lets requests through and logs it', async (t) => {
  restoreEnv = baseEnv({ AI_SEARCH_RATE_LIMIT_PER_MINUTE: 1 });
  const errors = t.mock.method(console, 'error', () => {});
  const broken: CounterStore = {
    hit: async () => {
      throw new Error('MongoDB is not connected');
    },
  };
  setCounterStore(broken);
  app = await startApp(await world());
  assert.equal((await search()).status, 200);
  assert.equal((await search()).status, 200);
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes('[limits] counter store failed')));
});

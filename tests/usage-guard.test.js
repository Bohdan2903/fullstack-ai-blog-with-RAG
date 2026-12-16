// Spending guards on the model-calling routes (usageGuard.ts): the AI_ENABLED kill switch, the
// app-wide daily limit and the cooldown after a provider 429. Each case checks that a refused
// request never reaches the model (the scripted model's call count does not move), and that
// search, which needs no model, keeps working.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { MemorySaver } from '@langchain/langgraph';
import { MemoryUsageRepo } from '../src/modules/ai/repos/usageRepo.ts';
import { AI_PAUSED, DAILY_LIMIT_REACHED, PROVIDER_QUOTA } from '../src/modules/ai/usageGuard.ts';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson } from './fakes.js';

const POSTS = [{ _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' }];

const withStatus = (message, status) => Object.assign(new Error(message), { status });

let restoreEnv;
let app;

afterEach(async () => {
  await app?.close();
  app = undefined;
  restoreEnv?.();
});

async function start(env, respond = standardScript({ relevant: true, answers: [] }), usage = new MemoryUsageRepo()) {
  restoreEnv = baseEnv(env);
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(respond);
  app = await startApp({ ...world, chatModel: chat.chatModel, checkpointer: new MemorySaver(), usage });
  return { chat, usage };
}

const ask = () => postJson(app.url, '/api/ai/ask', 'POST', { question: 'Do cats sleep?' });
const search = () => fetch(`${app.url}/api/ai/search?q=cats`);

describe('AI_ENABLED=false (kill switch)', () => {
  test('model routes answer 503 without calling the model, even with a key set', async () => {
    const { chat } = await start({ AI_ENABLED: 'false' });
    const res = await ask();
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { message: AI_PAUSED });
    const tags = await postJson(app.url, `/api/ai/posts/${POSTS[0]._id}/tags`, 'POST', {});
    assert.equal(tags.status, 503);
    assert.equal(chat.calls.length, 0);
  });

  test('search still works', async () => {
    await start({ AI_ENABLED: 'false' });
    assert.equal((await search()).status, 200);
  });

  test('any other value keeps AI on', async () => {
    const { chat } = await start({ AI_ENABLED: 'true' });
    assert.equal((await ask()).status, 200);
    assert.ok(chat.calls.length > 0);
  });
});

describe('AI_DAILY_LIMIT', () => {
  test('over the limit: 429 with a "today" message and Retry-After until UTC midnight, no model call', async () => {
    const { chat } = await start({ AI_DAILY_LIMIT: '2' });
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 200);
    const callsBefore = chat.calls.length;

    const res = await ask();
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { message: DAILY_LIMIT_REACHED });
    const retryAfter = Number(res.headers.get('retry-after'));
    assert.ok(retryAfter > 0 && retryAfter <= 24 * 3600, `Retry-After ${retryAfter}`);
    assert.equal(chat.calls.length, callsBefore, 'the model was not called');
    assert.equal((await search()).status, 200, 'search is not limited');
  });

  test('requests refused earlier (per-IP rate limit) do not use up the daily limit', async () => {
    const usage = new MemoryUsageRepo();
    await start({ AI_DAILY_LIMIT: '5', AI_RATE_LIMIT_PER_MINUTE: '1' }, undefined, usage);
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 429, 'per-IP limit');
    assert.equal((await ask()).status, 429, 'per-IP limit');
    assert.deepEqual([...usage.counts.values()], [1]);
  });

  test('0 turns the limit off', async () => {
    const usage = new MemoryUsageRepo();
    await start({ AI_DAILY_LIMIT: '0' }, undefined, usage);
    assert.equal((await ask()).status, 200);
    assert.equal(usage.counts.size, 0);
  });
});

describe('cooldown after a provider 429', () => {
  test('the next requests fail fast with Retry-After and never reach the provider', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { chat } = await start({ AI_QUOTA_COOLDOWN_SECONDS: '300' }, () => {
      throw withStatus('You exceeded your current quota', 429);
    });

    const first = await ask();
    assert.equal(first.status, 429);
    assert.deepEqual(await first.json(), { message: PROVIDER_QUOTA });
    const callsAfterFirst = chat.calls.length;
    assert.ok(callsAfterFirst > 0, 'the first request reached the provider');

    const second = await ask();
    assert.equal(second.status, 429);
    assert.deepEqual(await second.json(), { message: PROVIDER_QUOTA });
    const retryAfter = Number(second.headers.get('retry-after'));
    assert.ok(retryAfter > 0 && retryAfter <= 300, `Retry-After ${retryAfter}`);
    assert.equal(chat.calls.length, callsAfterFirst, 'the provider was not called again');
    assert.equal((await search()).status, 200, 'search is not affected');
  });

  test('requests go through again once the cooldown has passed', async (t) => {
    t.mock.method(console, 'error', () => {});
    let fail = true;
    const answer = standardScript({ relevant: true, answers: [] });
    await start({ AI_QUOTA_COOLDOWN_SECONDS: '1' }, (call) => {
      if (fail) throw withStatus('Too Many Requests', 429);
      return answer(call);
    });
    assert.equal((await ask()).status, 429);
    fail = false;
    assert.equal((await ask()).status, 429, 'still cooling down');
    await sleep(1100);
    assert.equal((await ask()).status, 200);
  });

  test('a 429 inside the streaming chat starts the cooldown too', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { chat } = await start({ AI_QUOTA_COOLDOWN_SECONDS: '300' }, () => {
      throw withStatus('You exceeded your current quota', 429);
    });
    const res = await postJson(app.url, '/api/ai/chat', 'POST', {
      threadId: 'guard-thread',
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Do cats sleep?' }] }],
    });
    const stream = await res.text();
    assert.match(stream, /free quota/, 'the stream carries the safe quota message');
    const callsAfterChat = chat.calls.length;

    const next = await ask();
    assert.equal(next.status, 429);
    assert.equal(chat.calls.length, callsAfterChat, 'the provider was not called again');
  });

  test('a provider 503 (overloaded) does not start a cooldown', async (t) => {
    t.mock.method(console, 'error', () => {});
    let fail = true;
    const answer = standardScript({ relevant: true, answers: [] });
    await start({}, (call) => {
      if (fail) throw withStatus('high demand', 503);
      return answer(call);
    });
    assert.equal((await ask()).status, 503);
    fail = false;
    assert.equal((await ask()).status, 200);
  });
});

describe('MemoryUsageRepo', () => {
  test('counts per day up to the limit', async () => {
    const repo = new MemoryUsageRepo();
    assert.equal(await repo.tryConsume('2026-12-16', 2), true);
    assert.equal(await repo.tryConsume('2026-12-16', 2), true);
    assert.equal(await repo.tryConsume('2026-12-16', 2), false);
    assert.equal(await repo.tryConsume('2026-12-17', 2), true, 'a new day starts from zero');
  });
});

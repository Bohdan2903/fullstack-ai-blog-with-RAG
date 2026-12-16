// Spending guards on the model-calling routes: the AI_ENABLED kill switch, the app-wide daily limit,
// the per-client rate limit and the cooldown after a provider 429. Each refused request is checked
// to never reach the model (the scripted call count does not move), and search, which needs no
// model, keeps working.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { MemorySaver } from '@langchain/langgraph';
import { MemoryUsageRepo } from '../src/modules/ai/repos/usageRepo.ts';
import { AI_PAUSED, DAILY_LIMIT_REACHED, PROVIDER_QUOTA, USER_DAILY_LIMIT_REACHED } from '../src/modules/ai/usageGuard.ts';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson, readJson, tokenFor, BOB } from './fakes.ts';
import type { Responder, TestApp } from './fakes.ts';

// The AI routes (except search) need a login: Alice's token.
const token = await tokenFor();

const POSTS = [{ _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' }];

const withStatus = (message: string, status: number) => Object.assign(new Error(message), { status });

let restoreEnv: (() => void) | undefined;
let app: TestApp | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  restoreEnv?.();
  restoreEnv = undefined;
});

async function start(env: Record<string, string>, respond: Responder = standardScript({ relevant: true, answers: [] }), usage = new MemoryUsageRepo()) {
  restoreEnv = baseEnv(env);
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(respond);
  app = await startApp({ ...world, chatModel: chat.chatModel, checkpointer: new MemorySaver(), usage });
  return { chat, usage };
}

const ask = () => postJson(app!.url, '/api/ai/ask', 'POST', { question: 'Do cats sleep?' }, token);
const search = () => fetch(`${app!.url}/api/ai/search?q=cats`);

describe('AI_ENABLED=false (kill switch)', () => {
  test('model routes answer 503 without calling the model; search still works', async () => {
    const { chat } = await start({ AI_ENABLED: 'false' });
    const res = await ask();
    assert.equal(res.status, 503);
    assert.deepEqual(await readJson(res), { message: AI_PAUSED });
    const tags = await postJson(app!.url, `/api/ai/posts/${POSTS[0]?._id}/tags`, 'POST', {}, token);
    assert.equal(tags.status, 503);
    assert.equal(chat.calls.length, 0);
    assert.equal((await search()).status, 200);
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
    assert.deepEqual(await readJson(res), { message: DAILY_LIMIT_REACHED });
    const retryAfter = Number(res.headers.get('retry-after'));
    assert.ok(retryAfter > 0 && retryAfter <= 24 * 3600, `Retry-After ${retryAfter}`);
    assert.equal(chat.calls.length, callsBefore, 'the model was not called');
    assert.equal((await search()).status, 200, 'search is not limited');
  });

  test('requests refused by the per-client rate limit do not use up the daily limit', async () => {
    const { usage } = await start({ AI_DAILY_LIMIT: '5', AI_RATE_LIMIT_PER_MINUTE: '1' });
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 429, 'per-client limit');
    assert.equal((await ask()).status, 429, 'per-client limit');
    assert.deepEqual([...usage.counts.values()], [1, 1], "one for the user's limit, one for the app's");
  });

  test("AI_USER_DAILY_LIMIT: one user's used-up limit leaves the others unaffected", async () => {
    const { chat } = await start({ AI_USER_DAILY_LIMIT: '1' });
    assert.equal((await ask()).status, 200);
    const callsBefore = chat.calls.length;
    const res = await ask();
    assert.equal(res.status, 429);
    assert.deepEqual(await readJson(res), { message: USER_DAILY_LIMIT_REACHED });
    assert.ok(Number(res.headers.get('retry-after')) > 0);
    assert.equal(chat.calls.length, callsBefore, 'the model was not called');
    const bob = await postJson(app!.url, '/api/ai/ask', 'POST', { question: 'Do cats sleep?' }, await tokenFor(BOB));
    assert.equal(bob.status, 200);
  });
});

describe('AI_RATE_LIMIT_PER_MINUTE', () => {
  test('requests over the per-client limit get 429 with Retry-After; search is not limited', async () => {
    await start({ AI_RATE_LIMIT_PER_MINUTE: '2', AI_DAILY_LIMIT: '0' });
    for (let i = 0; i < 2; i++) assert.equal((await ask()).status, 200);
    const limited = await ask();
    assert.equal(limited.status, 429);
    assert.match((await readJson<{ message: string }>(limited)).message, /Too many AI requests/);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal((await search()).status, 200);
  });
});

describe('cooldown after a provider 429', () => {
  test('the next requests fail fast with Retry-After and never reach the provider', async (t) => {
    t.mock.method(console, 'error', (..._args: unknown[]) => {});
    const { chat } = await start({ AI_QUOTA_COOLDOWN_SECONDS: '300' }, () => {
      throw withStatus('You exceeded your current quota', 429);
    });

    const first = await ask();
    assert.equal(first.status, 429);
    assert.deepEqual(await readJson(first), { message: PROVIDER_QUOTA });
    const callsAfterFirst = chat.calls.length;
    assert.ok(callsAfterFirst > 0, 'the first request reached the provider');

    const second = await ask();
    assert.equal(second.status, 429);
    assert.deepEqual(await readJson(second), { message: PROVIDER_QUOTA });
    const retryAfter = Number(second.headers.get('retry-after'));
    assert.ok(retryAfter > 0 && retryAfter <= 300, `Retry-After ${retryAfter}`);
    assert.equal(chat.calls.length, callsAfterFirst, 'the provider was not called again');
    assert.equal((await search()).status, 200, 'search is not affected');
  });

  test('requests go through again once the cooldown has passed', async (t) => {
    t.mock.method(console, 'error', (..._args: unknown[]) => {});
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
    t.mock.method(console, 'error', (..._args: unknown[]) => {});
    const { chat } = await start({ AI_QUOTA_COOLDOWN_SECONDS: '300' }, () => {
      throw withStatus('You exceeded your current quota', 429);
    });
    const res = await postJson(app!.url, '/api/ai/chat', 'POST', {
      threadId: 'guard-thread',
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Do cats sleep?' }] }],
    }, token);
    assert.match(await res.text(), /free quota/, 'the stream carries the safe quota message');
    const callsAfterChat = chat.calls.length;
    assert.equal((await ask()).status, 429);
    assert.equal(chat.calls.length, callsAfterChat, 'the provider was not called again');
  });
});

describe('AI_SEARCH_RATE_LIMIT_PER_MINUTE', () => {
  test('search is public but limited per client IP; model routes have their own window', async () => {
    await start({ AI_SEARCH_RATE_LIMIT_PER_MINUTE: '2' });
    assert.equal((await search()).status, 200);
    assert.equal((await search()).status, 200);
    const refused = await search();
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers.get('retry-after')) > 0);
    assert.equal((await ask()).status, 200);
  });
});

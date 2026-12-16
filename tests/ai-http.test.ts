// The AI routes' HTTP contract: request validation, status codes and bodies, the 503 without a key,
// and how provider failures map to 429, 503 and 502. Models are scripted fakes; nothing is sent to a
// provider.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { classifyAiError } from '../src/modules/ai/errors.ts';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import type { AiDeps } from '../src/modules/ai/container.ts';
import {
  scriptedChat,
  standardScript,
  memoryWorld,
  baseEnv,
  startApp,
  jsonLanguageModel,
  postJson,
  readJson,
  tokenFor,
} from './fakes.ts';
import type { Responder, TestApp } from './fakes.ts';

// The AI routes (except search) need a login: Alice's token.
const token = await tokenFor();

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', authorId: 'user-bob', title: 'Dogs', content: 'Dogs need daily walks.' },
  { _id: '65a000000000000000000003', author: 'Ann', title: 'Rust', content: 'Rust gives memory safety.' },
];
const UNKNOWN_ID = '65b000000000000000000000';

interface AskBody {
  answer: string;
  sources: { postId: string; title: string; author: string }[];
}

// The dependencies for one test: a fresh world, a scripted chat model and a one-shot language model.
async function aiDeps({
  script = standardScript({ relevant: true, answers: [{ text: 'Cats sleep [1].' }] }),
  languageModel,
}: { script?: Responder; languageModel?: AiDeps['languageModel'] } = {}) {
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(script);
  const deps: Partial<AiDeps> = {
    chatModel: chat.chatModel,
    embeddings: world.embeddings,
    vectorStore: world.vectorStore,
    indexer: world.indexer,
    posts: world.posts,
    checkpointer: new MemorySaver(),
    languageModel: languageModel ?? jsonLanguageModel({ summary: 'A short summary.' }),
  };
  return { chat, deps };
}

let restoreEnv: () => void;
let app: TestApp | undefined;
beforeEach(() => {
  restoreEnv = baseEnv();
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  restoreEnv();
});

describe('POST /api/ai/ask', () => {
  test('returns 200 with the answer and the sources; a missing, too long or non-string field is 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Tell me about cats' }, token);
    assert.equal(res.status, 200);
    const body = await readJson<AskBody>(res);
    assert.match(body.answer, /Cats sleep/);
    assert.ok(body.sources.length >= 1);
    for (const s of body.sources) assert.deepEqual(Object.keys(s).sort(), ['author', 'postId', 'title']);

    for (const bad of [{}, { question: '   ' }, { question: 'a'.repeat(1001) }, { question: 'hi', threadId: 42 }]) {
      const invalid = await postJson(app.url, '/api/ai/ask', 'POST', bad, token);
      assert.equal(invalid.status, 400, JSON.stringify(bad));
      assert.equal(typeof (await readJson<{ message: unknown }>(invalid)).message, 'string');
    }
  });
});

describe('POST /api/ai/posts/:id/summary and /tags', () => {
  test('summary returns 200 with the summary for an existing post', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]?._id}/summary`, 'POST', undefined, token);
    assert.equal(res.status, 200);
    assert.deepEqual(await readJson(res), { summary: 'A short summary.' });
  });

  test('an unknown post id is 404 and a malformed id is 400, for both summary and tags', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const missing = await postJson(app.url, `/api/ai/posts/${UNKNOWN_ID}/summary`, 'POST', undefined, token);
    assert.equal(missing.status, 404);
    assert.deepEqual(await readJson(missing), { message: 'Post not found' });
    assert.equal((await postJson(app.url, `/api/ai/posts/${UNKNOWN_ID}/tags`, 'POST', undefined, token)).status, 404);
    assert.equal((await postJson(app.url, '/api/ai/posts/xyz/tags', 'POST', undefined, token)).status, 400);
  });

  test('tags are normalized (lower case, hyphens), de-duplicated and capped at 6', async () => {
    const cases: { reply: string[]; expect: string[] }[] = [
      { reply: ['Machine Learning', 'Cats', 'pets', 'Sleep Habits'], expect: ['machine-learning', 'cats', 'pets', 'sleep-habits'] },
      { reply: ['a-tag', 'A Tag', 'b-tag', 'c-tag', 'd-tag', 'e-tag'], expect: ['a-tag', 'b-tag', 'c-tag', 'd-tag', 'e-tag'] },
      { reply: ['t-one', 't-two', 't-three', 't-four', 't-five', 't-six', 't-seven'], expect: ['t-one', 't-two', 't-three', 't-four', 't-five', 't-six'] },
    ];
    for (const { reply, expect } of cases) {
      const { deps } = await aiDeps({ languageModel: jsonLanguageModel({ tags: reply }) });
      app = await startApp(deps);
      const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]?._id}/tags`, 'POST', undefined, token);
      assert.equal(res.status, 200, await res.clone().text());
      assert.deepEqual((await readJson<{ tags: string[] }>(res)).tags, expect);
      await app.close();
      app = undefined;
    }
  });
});

describe('GET /api/ai/search', () => {
  test('returns ranked hits with the best match first; author filters the hits', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await fetch(`${app.url}/api/ai/search?q=${encodeURIComponent('rust memory safety')}&limit=2`);
    assert.equal(res.status, 200);
    const body = await readJson<{ query: string; hits: { postId: string; score: number; snippet: string }[] }>(res);
    assert.equal(body.query, 'rust memory safety');
    assert.ok(body.hits.length <= 2);
    assert.equal(body.hits[0]?.postId, POSTS[2]?._id);
    assert.equal(typeof body.hits[0]?.score, 'number');
    assert.equal(typeof body.hits[0]?.snippet, 'string');

    const filtered = await readJson<{ hits: { author: string; authorId: string }[] }>(
      await fetch(`${app.url}/api/ai/search?q=dogs%20cats%20rust&authorId=user-bob`),
    );
    assert.ok(filtered.hits.length >= 1);
    assert.ok(filtered.hits.every((h) => h.authorId === 'user-bob' && h.author === 'Bob'));
    assert.equal((await fetch(`${app.url}/api/ai/search?q=dogs&authorId=${encodeURIComponent('{"$ne":1}')}`)).status, 400);
  });

  test('a missing q or a bad limit returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const missing = await fetch(`${app.url}/api/ai/search`);
    assert.equal(missing.status, 400);
    assert.equal(typeof (await readJson<{ message: unknown }>(missing)).message, 'string');
    for (const limit of ['0', 'abc', '11']) {
      assert.equal((await fetch(`${app.url}/api/ai/search?q=x&limit=${limit}`)).status, 400, `limit=${limit}`);
    }
  });
});

describe('without ANTHROPIC_API_KEY', () => {
  test('every model route answers 503 with the same message, and search still works', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ ANTHROPIC_API_KEY: undefined });
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const cases: [string, unknown][] = [
      ['/api/ai/ask', { question: 'Cats?' }],
      ['/api/ai/chat', { threadId: 't', messages: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }] }],
      [`/api/ai/posts/${POSTS[0]?._id}/summary`, undefined],
      [`/api/ai/posts/${POSTS[0]?._id}/tags`, undefined],
    ];
    for (const [path, body] of cases) {
      const res = await postJson(app.url, path, 'POST', body, token);
      assert.equal(res.status, 503, `${path} should be 503`);
      assert.deepEqual(await readJson(res), { message: 'AI features are not configured' });
    }
    assert.equal((await fetch(`${app.url}/api/ai/search?q=cats`)).status, 200);
  });
});

describe('provider failures', () => {
  test('classifyAiError maps the status on the error, its cause or its last retry, and the stream text', () => {
    const withStatus = (message: string, status: number) => Object.assign(new Error(message), { status });
    assert.equal(classifyAiError(withStatus('x', 429)).status, 429);
    assert.equal(classifyAiError({ statusCode: 429 }).status, 429);
    assert.equal(classifyAiError(new Error('wrapped', { cause: withStatus('y', 503) })).status, 503);
    assert.equal(classifyAiError({ lastError: { statusCode: 429 } }).status, 429);
    assert.equal(classifyAiError(withStatus('overloaded', 529)).status, 503);
    assert.equal(classifyAiError('[429 Too Many Requests] You exceeded your current quota').status, 429);
    assert.equal(classifyAiError('[503 Service Unavailable] high demand').status, 503);
    const generic = classifyAiError(new Error('model unavailable: secret detail'));
    assert.equal(generic.status, 502);
    assert.doesNotMatch(generic.message, /secret/);
    assert.equal(classifyAiError(withStatus('bad request', 400)).status, 502);
  });

  test('over HTTP a provider 429 is 429 with a retry hint, 503 stays 503, anything else is a generic 502', async (t) => {
    // Only the unexplained 502 is an [error] line (the CloudWatch alarm counts those); the expected
    // 429 and 503 get an [ai] warning. The logs carry the provider text, the response never does.
    const errors: string[] = [];
    const warnings: string[] = [];
    t.mock.method(console, 'error', (...args: unknown[]) => errors.push(args.join(' ')));
    t.mock.method(console, 'warn', (...args: unknown[]) => warnings.push(args.join(' ')));
    const withStatus = (message: string, status: number) => Object.assign(new Error(message), { status });
    const cases: [Error, number][] = [
      [withStatus('quota exceeded for metric ...', 429), 429],
      [withStatus('high demand', 503), 503],
      [new Error('upstream secret detail'), 502],
    ];
    for (const [error, status] of cases) {
      const chat = scriptedChat(() => {
        throw error;
      });
      app = await startApp({ ...(await memoryWorld([POSTS[0]!])), chatModel: chat.chatModel, checkpointer: new MemorySaver() });
      const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Do cats sleep?' }, token);
      assert.equal(res.status, status);
      const body = await readJson<{ message: string }>(res);
      assert.doesNotMatch(body.message, /metric|secret/, 'upstream text is not returned');
      if (status === 429) assert.match(body.message, /rate limit/i);
      await app.close();
      app = undefined;
    }
    assert.equal(errors.filter((l) => l.startsWith('[error]')).length, 1);
    assert.match(errors.join('\n'), /\[error\] POST \/api\/ai\/ask: upstream secret detail/);
    assert.equal(warnings.filter((l) => /^\[ai\] provider (429|503)/.test(l)).length, 2);
  });

  test('a failing store behind an AI route goes through the shared error handler', async (t) => {
    t.mock.method(console, 'error', (..._args: unknown[]) => {});
    const threads = new MemoryThreadsRepo();
    app = await startApp({ ...(await memoryWorld([])), threads, checkpointer: new MemorySaver() });
    const list = () => fetch(`${app!.url}/api/ai/threads`, { headers: { Authorization: `Bearer ${token}` } });
    t.mock.method(threads, 'list', async () => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    });
    const down = await list();
    assert.equal(down.status, 503, 'an unreachable database is 503, as on the other routes');
    assert.equal(down.headers.get('retry-after'), '5');
    t.mock.method(threads, 'list', async () => {
      throw new Error('bug with internal detail');
    });
    const broken = await list();
    assert.equal(broken.status, 500);
    assert.deepEqual(await readJson(broken), { message: 'Internal server error' });
  });
});

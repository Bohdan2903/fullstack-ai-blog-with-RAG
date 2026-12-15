import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { MockLanguageModelV4 } from 'ai/test';
import {
  scriptedChat,
  standardScript,
  memoryWorld,
  baseEnv,
  startApp,
  jsonLanguageModel,
  postJson,
} from './fakes.js';

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks.' },
  { _id: '65a000000000000000000003', author: 'Ann', title: 'Rust', content: 'Rust gives memory safety.' },
];
const UNKNOWN_ID = '65b000000000000000000000';

// Builds the AI dependencies for one test. Each test gets a fresh world and a fresh script.
async function aiDeps({ script = standardScript({ relevant: true, answers: [{ text: 'Cats sleep [1].' }] }), languageModel } = {}) {
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(script);
  return {
    chat,
    deps: {
      chatModel: chat.chatModel,
      embeddings: world.embeddings,
      vectorStore: world.vectorStore,
      indexer: world.indexer,
      posts: world.posts,
      checkpointer: new MemorySaver(),
      languageModel: languageModel ?? jsonLanguageModel({ summary: 'A short summary.' }),
    },
  };
}

let restoreEnv;
let app;
beforeEach(() => {
  restoreEnv = baseEnv();
});
afterEach(async () => {
  if (app) await app.close();
  app = undefined;
  restoreEnv();
});

describe('AC-14 POST /api/ai/ask', () => {
  test('returns 200 with answer and sources', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Tell me about cats' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(typeof body.answer, 'string');
    assert.match(body.answer, /Cats sleep/);
    assert.ok(Array.isArray(body.sources));
    assert.ok(body.sources.length >= 1);
    for (const s of body.sources) {
      assert.deepEqual(Object.keys(s).sort(), ['author', 'postId', 'title']);
    }
  });

  test('the not-found path answers 200 with an empty sources list', async () => {
    const { deps } = await aiDeps({ script: standardScript({ relevant: false }) });
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Quantum chromodynamics?' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.answer, /could not find/i);
    assert.deepEqual(body.sources, []);
  });

  test('threadId is optional, and a given threadId keeps memory across calls', async () => {
    const script = standardScript({
      relevant: true,
      answers: [{ text: 'First reply.' }, { text: 'Second reply.' }],
    });
    const { deps, chat } = await aiDeps({ script });
    app = await startApp(deps);
    await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?', threadId: 'api-thread' });
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'More?', threadId: 'api-thread' });
    assert.equal(res.status, 200);
    const second = chat.of('answer')[1];
    assert.match(second.messages.map((m) => String(m.content)).join('\n'), /Cats\?/);
  });

  test('AC-15 a missing question returns 400 with a message', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    for (const body of [{}, { question: '' }, { question: '   ' }]) {
      const res = await postJson(app.url, '/api/ai/ask', 'POST', body);
      assert.equal(res.status, 400);
      assert.equal(typeof (await res.json()).message, 'string');
    }
  });

  test('a question over 1000 characters returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'a'.repeat(1001) });
    assert.equal(res.status, 400);
  });

  test('a non-string threadId returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'hi', threadId: 42 });
    assert.equal(res.status, 400);
  });

  test('a model failure maps to 502 with the error shape', async (t) => {
    t.mock.method(console, 'error', () => {});
    const broken = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('upstream exploded');
      },
    });
    const { deps } = await aiDeps({
      script: () => {
        throw new Error('model unavailable');
      },
    });
    app = await startApp({ ...deps, languageModel: broken });
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?' });
    assert.equal(res.status, 502);
    assert.equal(typeof (await res.json()).message, 'string');
  });
});

describe('AC-17 POST /api/ai/chat request validation', () => {
  test('without threadId returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', {
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /threadId/);
  });

  test('without a user message returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', { threadId: 't1', messages: [] });
    assert.equal(res.status, 400);
  });
});

describe('AC-18 POST /api/ai/posts/:id/summary', () => {
  test('returns 200 with a summary for an existing post', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]._id}/summary`, 'POST');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { summary: 'A short summary.' });
  });

  test('returns 404 for an unknown id', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${UNKNOWN_ID}/summary`, 'POST');
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { message: 'Post not found' });
  });

  test('returns 400 for an invalid id', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/posts/not-an-id/summary', 'POST');
    assert.equal(res.status, 400);
  });

  test('a model failure returns 502', async (t) => {
    t.mock.method(console, 'error', () => {});
    const broken = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('down');
      },
    });
    const { deps } = await aiDeps({ languageModel: broken });
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]._id}/summary`, 'POST');
    assert.equal(res.status, 502);
  });
});

describe('AC-19 POST /api/ai/posts/:id/tags', () => {
  test('returns 3 to 6 lowercase tags with no spaces', async () => {
    const { deps } = await aiDeps({
      languageModel: jsonLanguageModel({ tags: ['Machine Learning', 'Cats', 'pets', 'Sleep Habits'] }),
    });
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]._id}/tags`, 'POST');
    assert.equal(res.status, 200);
    const { tags } = await res.json();
    assert.ok(tags.length >= 3 && tags.length <= 6, `got ${tags.length} tags`);
    for (const tag of tags) {
      assert.equal(tag, tag.toLowerCase());
      assert.doesNotMatch(tag, /\s/);
    }
    assert.ok(tags.includes('machine-learning'), 'spaces become hyphens');
    assert.ok(tags.includes('sleep-habits'));
  });

  test('duplicate tags are removed after normalization', async () => {
    const { deps } = await aiDeps({
      languageModel: jsonLanguageModel({ tags: ['a-tag', 'A Tag', 'b-tag', 'c-tag', 'd-tag', 'e-tag'] }),
    });
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]._id}/tags`, 'POST');
    assert.equal(res.status, 200, await res.clone().text());
    const { tags } = await res.json();
    assert.equal(new Set(tags).size, tags.length);
    assert.ok(tags.includes('a-tag'));
    assert.ok(tags.length <= 6);
  });

  // actions.js sets .max(6) on the schema, but the comment there says the schema stays loose and the
  // code caps at 6 after normalization. A 7-tag reply should still be capped, not rejected.
  test('a model reply with 7 tags is capped to 6 instead of failing', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { deps } = await aiDeps({
      languageModel: jsonLanguageModel({ tags: ['t-one', 't-two', 't-three', 't-four', 't-five', 't-six', 't-seven'] }),
    });
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]._id}/tags`, 'POST');
    assert.equal(res.status, 200, `expected 200, got ${res.status}`);
    const { tags } = await res.json();
    assert.equal(tags.length, 6);
  });

  test('fewer than 3 usable tags returns 502', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { deps } = await aiDeps({ languageModel: jsonLanguageModel({ tags: ['only-one', 'two'] }) });
    app = await startApp(deps);
    const res = await postJson(app.url, `/api/ai/posts/${POSTS[0]._id}/tags`, 'POST');
    assert.equal(res.status, 502);
  });

  test('unknown id returns 404 and invalid id returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    assert.equal((await postJson(app.url, `/api/ai/posts/${UNKNOWN_ID}/tags`, 'POST')).status, 404);
    assert.equal((await postJson(app.url, '/api/ai/posts/xyz/tags', 'POST')).status, 400);
  });
});

describe('AC-20 GET /api/ai/search', () => {
  test('returns ranked hits for a query', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await fetch(`${app.url}/api/ai/search?q=${encodeURIComponent('rust memory safety')}&limit=2`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.query, 'rust memory safety');
    assert.ok(body.hits.length <= 2);
    assert.equal(body.hits[0].postId, POSTS[2]._id);
    assert.equal(typeof body.hits[0].score, 'number');
    assert.equal(typeof body.hits[0].snippet, 'string');
  });

  test('the author filter limits hits to that author', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await fetch(`${app.url}/api/ai/search?q=dogs%20cats%20rust&author=Bob`);
    const { hits } = await res.json();
    assert.ok(hits.length >= 1);
    assert.ok(hits.every((h) => h.author === 'Bob'));
  });

  test('missing q returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    const res = await fetch(`${app.url}/api/ai/search`);
    assert.equal(res.status, 400);
    assert.equal(typeof (await res.json()).message, 'string');
  });

  test('a bad limit returns 400', async () => {
    const { deps } = await aiDeps();
    app = await startApp(deps);
    assert.equal((await fetch(`${app.url}/api/ai/search?q=x&limit=0`)).status, 400);
    assert.equal((await fetch(`${app.url}/api/ai/search?q=x&limit=abc`)).status, 400);
    assert.equal((await fetch(`${app.url}/api/ai/search?q=x&limit=11`)).status, 400);
  });
});

describe('AC-21 503 without ANTHROPIC_API_KEY', () => {
  test('every AI endpoint except search returns 503, and search still works', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ ANTHROPIC_API_KEY: undefined });
    const { deps } = await aiDeps();
    app = await startApp(deps);

    const cases = [
      ['/api/ai/ask', { question: 'Cats?' }],
      ['/api/ai/chat', { threadId: 't', messages: [{ role: 'user', parts: [{ type: 'text', text: 'Hi' }] }] }],
      [`/api/ai/posts/${POSTS[0]._id}/summary`, undefined],
      [`/api/ai/posts/${POSTS[0]._id}/tags`, undefined],
    ];
    for (const [path, body] of cases) {
      const res = await postJson(app.url, path, 'POST', body);
      assert.equal(res.status, 503, `${path} should be 503`);
      assert.deepEqual(await res.json(), { message: 'AI features are not configured' });
    }

    const search = await fetch(`${app.url}/api/ai/search?q=cats`);
    assert.equal(search.status, 200);
  });

  test('an empty key counts as not configured', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ ANTHROPIC_API_KEY: '' });
    const { deps } = await aiDeps();
    app = await startApp(deps);
    assert.equal((await postJson(app.url, '/api/ai/ask', 'POST', { question: 'x' })).status, 503);
  });
});

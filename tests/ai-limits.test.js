import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { MemorySaver } from '@langchain/langgraph';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { recentHistory } from '../src/modules/ai/agent/graph.js';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson } from './fakes.js';

// Cost and abuse limits on the AI routes: history sent to the model, one-off questions, client
// aborts and the per-client rate limit.

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks.' },
];

async function aiDeps(script = standardScript({ relevant: true, answers: [] })) {
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(script);
  const checkpointer = new MemorySaver();
  const threads = new MemoryThreadsRepo();
  return {
    chat,
    checkpointer,
    threads,
    deps: {
      chatModel: chat.chatModel,
      embeddings: world.embeddings,
      vectorStore: world.vectorStore,
      indexer: world.indexer,
      posts: world.posts,
      checkpointer,
      threads,
    },
  };
}

const humanTexts = (messages) => messages.filter((m) => m.type === 'human').map((m) => String(m.content));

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

describe('recentHistory', () => {
  const call = (id) => ({ id, name: 'search_posts', args: { query: 'q' }, type: 'tool_call' });

  test('keeps the last N user turns and cuts at a user message', () => {
    const messages = [
      new HumanMessage('q1'),
      new AIMessage('a1'),
      new HumanMessage('q2'),
      new AIMessage({ content: '', tool_calls: [call('c1')] }),
      new ToolMessage({ content: 'r1', tool_call_id: 'c1' }),
      new AIMessage('a2'),
      new HumanMessage('q3'),
    ];
    const kept = recentHistory(messages, 2);
    assert.deepEqual(humanTexts(kept), ['q2', 'q3']);
    assert.equal(kept[0].type, 'human');
    assert.equal(kept.length, 5, 'the tool call and its result stay together');
    assert.equal(recentHistory(messages, 10).length, messages.length);
  });

  test('drops a tool call that never got a result, and a result without its call', () => {
    const messages = [
      new HumanMessage('q1'),
      new AIMessage({ content: '', tool_calls: [call('open')] }),
      new HumanMessage('q2'),
      new ToolMessage({ content: 'orphan', tool_call_id: 'gone' }),
      new AIMessage({ content: '', tool_calls: [call('ok')] }),
      new ToolMessage({ content: 'r', tool_call_id: 'ok' }),
    ];
    const kept = recentHistory(messages, 10);
    assert.deepEqual(
      kept.map((m) => m.type),
      ['human', 'human', 'ai', 'tool'],
    );
    assert.equal(kept.at(-1).tool_call_id, 'ok');
  });

  test('drops a question that never got an answer (two user messages in a row)', () => {
    const messages = [new HumanMessage('aborted'), new HumanMessage('q2'), new AIMessage('a2'), new HumanMessage('q3')];
    assert.deepEqual(humanTexts(recentHistory(messages, 10)), ['q2', 'q3']);
  });
});

// Every tool call the answer model sees has its result, and every result has its call.
function assertToolPairs(messages) {
  const callIds = messages.filter((m) => m.type === 'ai').flatMap((m) => (m.tool_calls ?? []).map((c) => c.id));
  const resultIds = messages.filter((m) => m.type === 'tool').map((m) => m.tool_call_id);
  assert.deepEqual([...resultIds].sort(), [...callIds].sort());
}

describe('tool calls stay paired with their results across turns', () => {
  for (const route of ['chat', 'ask']) {
    test(`over /api/ai/${route}`, async () => {
      const { deps, chat } = await aiDeps(
        standardScript({
          relevant: true,
          answers: [
            { toolCalls: [{ name: 'list_posts', args: {}, id: 'call_t1' }] },
            { text: 'Two posts [1][2].' },
            { toolCalls: [{ name: 'get_post', args: { postId: POSTS[0]._id }, id: 'call_t2' }] },
            { text: 'Cats sleep [1].' },
          ],
        }),
      );
      app = await startApp(deps);
      for (const question of ['List the posts', 'Tell me about cats']) {
        const res =
          route === 'chat'
            ? await postJson(app.url, '/api/ai/chat', 'POST', {
                threadId: `pairs-${route}`,
                messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: question }] }],
              })
            : await postJson(app.url, '/api/ai/ask', 'POST', { question, threadId: `pairs-${route}` });
        assert.equal(res.status, 200);
        await res.text();
      }
      const answers = chat.of('answer');
      assert.equal(answers.length, 4);
      for (const call of answers) assertToolPairs(call.messages);
      const last = answers.at(-1).messages;
      assert.deepEqual(
        last.filter((m) => m.type === 'tool').map((m) => m.tool_call_id),
        ['call_t1', 'call_t2'],
        'the first turn\'s tool result is still in the history',
      );
    });
  }
});

describe('AI_HISTORY_TURNS caps the history sent to the answer model', () => {
  test('with 1, the third question is sent without the earlier ones', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AI_HISTORY_TURNS: '1' });
    const { deps, chat } = await aiDeps();
    app = await startApp(deps);
    for (const question of ['Cats first?', 'Dogs second?', 'Cats third?']) {
      const res = await postJson(app.url, '/api/ai/ask', 'POST', { question, threadId: 'capped' });
      assert.equal(res.status, 200);
    }
    const third = chat.of('answer')[2];
    assert.deepEqual(humanTexts(third.messages), ['Cats third?']);
  });

  test('by default earlier turns are still sent (memory works)', async () => {
    const { deps, chat } = await aiDeps();
    app = await startApp(deps);
    await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats first?', threadId: 'full' });
    await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats again?', threadId: 'full' });
    assert.deepEqual(humanTexts(chat.of('answer')[1].messages), ['Cats first?', 'Cats again?']);
  });
});

describe('POST /api/ai/ask without a threadId', () => {
  test('stores no checkpoint', async () => {
    const { deps, checkpointer } = await aiDeps();
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Tell me about cats' });
    assert.equal(res.status, 200);
    assert.match((await res.json()).answer, /Default answer/);
    assert.equal(Object.keys(checkpointer.storage).length, 0);

    await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?', threadId: 'kept' });
    assert.deepEqual(Object.keys(checkpointer.storage), ['kept'], 'a thread still gets its memory');
  });
});

describe('client abort on POST /api/ai/chat', () => {
  test('stops the run: no further model calls and no saved turn', async (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'log', () => {});
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let answerStarted;
    const started = new Promise((resolve) => {
      answerStarted = resolve;
    });
    const standard = standardScript({ relevant: true });
    const { deps, chat, threads } = await aiDeps(async (call) => {
      if (call.kind === 'structured') return standard(call);
      answerStarted();
      await gate;
      return { text: 'Too late [1].' };
    });
    app = await startApp(deps);

    const client = new AbortController();
    const pending = fetch(`${app.url}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: 'gone', messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Cats?' }] }] }),
      signal: client.signal,
    }).then((res) => res.text());
    await started;
    client.abort();
    await pending.catch(() => {});
    await sleep(100); // let the server see the closed connection
    release();
    await sleep(200);

    assert.equal(chat.of('answer').length, 1);
    assert.deepEqual(await threads.list(), [], 'the aborted turn is not saved');
  });
});

describe('AI_RATE_LIMIT_PER_MINUTE', () => {
  test('requests over the limit get 429 with Retry-After; search is not limited', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AI_RATE_LIMIT_PER_MINUTE: '2' });
    const { deps } = await aiDeps();
    app = await startApp(deps);
    for (let i = 0; i < 2; i++) {
      const ok = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?' });
      assert.equal(ok.status, 200);
    }
    const limited = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?' });
    assert.equal(limited.status, 429);
    assert.match((await limited.json()).message, /Too many AI requests/);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);

    const search = await fetch(`${app.url}/api/ai/search?q=cats`);
    assert.equal(search.status, 200);
  });

  test('0 turns the limit off', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AI_RATE_LIMIT_PER_MINUTE: '0' });
    const { deps } = await aiDeps();
    app = await startApp(deps);
    for (let i = 0; i < 25; i++) {
      const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?' });
      assert.equal(res.status, 200);
    }
  });
});

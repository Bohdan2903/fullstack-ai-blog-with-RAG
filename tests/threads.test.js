// Saved chats: every finished turn is stored as a transcript, listed newest first, loaded back as
// AI SDK UI messages (so useChat can show it after a page reload) and deleted together with the
// agent's memory in the checkpointer.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.js';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson } from './fakes.js';

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks.' },
];

const chatBody = (text, threadId) => ({
  threadId,
  messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text }] }],
});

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

async function start(answers, { threads = new MemoryThreadsRepo(), checkpointer = new MemorySaver() } = {}) {
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(standardScript({ relevant: true, answers }));
  app = await startApp({ ...world, chatModel: chat.chatModel, checkpointer, threads });
  return { threads, checkpointer };
}

const getJson = async (path) => {
  const res = await fetch(`${app.url}${path}`);
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
};

describe('saving and loading chats', () => {
  test('a streamed chat turn is saved and listed with the first question as its title', async () => {
    await start([{ text: 'Cats sleep a lot [1].' }]);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Do cats sleep a lot?', 'chat-1'));
    await res.text(); // the turn is saved when the stream finishes

    const { status, body } = await getJson('/api/ai/threads');
    assert.equal(status, 200);
    assert.equal(body.length, 1);
    assert.equal(body[0].threadId, 'chat-1');
    assert.equal(body[0].title, 'Do cats sleep a lot?');
    assert.equal(body[0].turnCount, 1);
  });

  test('a saved chat loads back as UI messages with answers and sources, in order', async () => {
    await start([{ text: 'Cats sleep a lot [1].' }, { text: 'Up to 16 hours [1].' }]);
    await (await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Do cats sleep a lot?', 'chat-2'))).text();
    await (await postJson(app.url, '/api/ai/chat', 'POST', chatBody('How long?', 'chat-2'))).text();

    const { status, body } = await getJson('/api/ai/threads/chat-2');
    assert.equal(status, 200);
    assert.equal(body.title, 'Do cats sleep a lot?');
    assert.deepEqual(
      body.messages.map((m) => [m.role, m.parts[0].text]),
      [
        ['user', 'Do cats sleep a lot?'],
        ['assistant', 'Cats sleep a lot [1].'],
        ['user', 'How long?'],
        ['assistant', 'Up to 16 hours [1].'],
      ],
    );
    const sources = body.messages[1].parts.find((p) => p.type === 'data-sources');
    assert.ok(sources.data.sources.some((s) => s.title === 'Cats'));
    assert.equal(new Set(body.messages.map((m) => m.id)).size, 4, 'message ids are unique');
  });

  test('POST /ask with a threadId is saved too; without one it is not', async () => {
    await start([{ text: 'Cats sleep [1].' }, { text: 'Dogs walk [1].' }]);
    await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?', threadId: 'ask-1' });
    await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Dogs?' });

    const { body } = await getJson('/api/ai/threads');
    assert.deepEqual(body.map((t) => t.threadId), ['ask-1']);
  });

  test('the list is newest first', async () => {
    await start([{ text: 'A [1].' }, { text: 'B [1].' }, { text: 'C [1].' }]);
    for (const [id, q] of [['old', 'Cats?'], ['new', 'Dogs?'], ['old', 'More cats?']]) {
      await (await postJson(app.url, '/api/ai/chat', 'POST', chatBody(q, id))).text();
    }
    const { body } = await getJson('/api/ai/threads');
    assert.deepEqual(body.map((t) => t.threadId), ['old', 'new'], 'the thread updated last comes first');
  });

  test('a failing transcript store does not break the answer', async (t) => {
    t.mock.method(console, 'error', () => {});
    const threads = new MemoryThreadsRepo();
    threads.recordTurn = async () => {
      throw new Error('db down');
    };
    await start([{ text: 'Cats sleep [1].' }], { threads });
    const res = await postJson(app.url, '/api/ai/ask', 'POST', { question: 'Cats?', threadId: 'x' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).answer, 'Cats sleep [1].');
  });

  test('thread routes work without an API key', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ ANTHROPIC_API_KEY: undefined });
    await start([]);
    assert.equal((await getJson('/api/ai/threads')).status, 200);
  });
});

describe('deleting chats and validation', () => {
  test('DELETE removes the transcript and the agent memory', async () => {
    const { checkpointer } = await start([{ text: 'Cats sleep [1].' }]);
    await (await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'chat-del'))).text();
    const config = { configurable: { thread_id: 'chat-del' } };
    assert.ok(await checkpointer.getTuple(config), 'memory exists before delete');

    const res = await fetch(`${app.url}/api/ai/threads/chat-del`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.equal((await getJson('/api/ai/threads/chat-del')).status, 404);
    assert.equal(await checkpointer.getTuple(config), undefined, 'memory is gone');
    assert.deepEqual((await getJson('/api/ai/threads')).body, []);
  });

  test('unknown and invalid thread ids', async () => {
    await start([]);
    assert.equal((await getJson('/api/ai/threads/nope')).status, 404);
    assert.equal((await fetch(`${app.url}/api/ai/threads/nope`, { method: 'DELETE' })).status, 404);
    assert.equal((await getJson('/api/ai/threads/bad%20id')).status, 400);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'bad id'));
    assert.equal(res.status, 400);
  });
});

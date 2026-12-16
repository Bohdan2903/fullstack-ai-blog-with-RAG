// Saved chats: every streamed turn is stored as a transcript, listed with its first question as the
// title, loaded back as AI SDK UI messages (so the page can show it after a reload), and deleted
// together with the agent's memory in the checkpointer.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson, readJson } from './fakes.ts';
import type { TestApp } from './fakes.ts';

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks.' },
];

const chatBody = (text: string, threadId: string) => ({
  threadId,
  messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text }] }],
});

interface ThreadSummary {
  threadId: string;
  title: string;
  turnCount: number;
}

interface UiMessage {
  id: string;
  role: string;
  parts: { type: string; text?: string; data?: { sources: { title: string }[] } }[];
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

async function start(answers: { text: string }[]) {
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(standardScript({ relevant: true, answers }));
  const checkpointer = new MemorySaver();
  const threads = new MemoryThreadsRepo();
  app = await startApp({ ...world, chatModel: chat.chatModel, checkpointer, threads });
  return { checkpointer, threads };
}

const getJson = async <T>(path: string) => {
  const res = await fetch(`${app!.url}${path}`);
  return { status: res.status, body: await readJson<T>(res) };
};

describe('saved chats', () => {
  test('a streamed turn is saved and listed with its first question as the title', async () => {
    await start([{ text: 'Cats sleep a lot [1].' }]);
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Do cats sleep a lot?', 'chat-1'))).text();

    const { status, body } = await getJson<ThreadSummary[]>('/api/ai/threads');
    assert.equal(status, 200);
    assert.deepEqual(body.map((t) => [t.threadId, t.title, t.turnCount]), [['chat-1', 'Do cats sleep a lot?', 1]]);
  });

  test('a saved chat loads back as UI messages with their sources, in order, with unique ids', async () => {
    await start([{ text: 'Cats sleep a lot [1].' }, { text: 'Up to 16 hours [1].' }]);
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Do cats sleep a lot?', 'chat-2'))).text();
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('How long?', 'chat-2'))).text();

    const { status, body } = await getJson<{ title: string; messages: UiMessage[] }>('/api/ai/threads/chat-2');
    assert.equal(status, 200);
    assert.equal(body.title, 'Do cats sleep a lot?');
    assert.deepEqual(
      body.messages.map((m) => [m.role, m.parts[0]?.text]),
      [
        ['user', 'Do cats sleep a lot?'],
        ['assistant', 'Cats sleep a lot [1].'],
        ['user', 'How long?'],
        ['assistant', 'Up to 16 hours [1].'],
      ],
    );
    const sources = body.messages[1]?.parts.find((p) => p.type === 'data-sources');
    assert.ok(sources?.data?.sources.some((s) => s.title === 'Cats'));
    assert.equal(new Set(body.messages.map((m) => m.id)).size, 4, 'message ids are unique');
  });
});

describe('deleting chats and validation', () => {
  test('DELETE removes the transcript and the agent memory', async () => {
    const { checkpointer } = await start([{ text: 'Cats sleep [1].' }]);
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'chat-del'))).text();
    const config = { configurable: { thread_id: 'chat-del' } };
    assert.ok(await checkpointer.getTuple(config), 'memory exists before delete');

    const res = await fetch(`${app!.url}/api/ai/threads/chat-del`, { method: 'DELETE' });
    assert.equal(res.status, 204);
    assert.equal((await getJson('/api/ai/threads/chat-del')).status, 404);
    assert.equal(await checkpointer.getTuple(config), undefined, 'memory is gone');
    assert.deepEqual((await getJson<ThreadSummary[]>('/api/ai/threads')).body, []);
  });

  test('unknown thread ids are 404, malformed ids are 400', async () => {
    await start([]);
    assert.equal((await getJson('/api/ai/threads/nope')).status, 404);
    assert.equal((await fetch(`${app!.url}/api/ai/threads/nope`, { method: 'DELETE' })).status, 404);
    assert.equal((await getJson('/api/ai/threads/bad%20id')).status, 400);
    assert.equal((await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'bad id'))).status, 400);
  });
});

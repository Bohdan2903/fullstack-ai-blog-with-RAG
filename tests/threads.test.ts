// Saved chats: every streamed turn is stored as a transcript, listed with its first question as the
// title, loaded back as AI SDK UI messages (so the page can show it after a reload), and deleted
// together with the agent's memory in the checkpointer.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson, readJson, tokenFor, ALICE, BOB } from './fakes.ts';
import type { TestApp } from './fakes.ts';

// The AI routes (except search) need a login: Alice's token.
const token = await tokenFor();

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

const getJson = async <T>(path: string, as = token) => {
  const res = await fetch(`${app!.url}${path}`, { headers: { authorization: `Bearer ${as}` } });
  return { status: res.status, body: await readJson<T>(res) };
};

describe('saved chats', () => {
  test('a streamed turn is saved and listed with its first question as the title', async () => {
    await start([{ text: 'Cats sleep a lot [1].' }]);
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Do cats sleep a lot?', 'chat-1'), token)).text();

    const { status, body } = await getJson<ThreadSummary[]>('/api/ai/threads');
    assert.equal(status, 200);
    assert.deepEqual(body.map((t) => [t.threadId, t.title, t.turnCount]), [['chat-1', 'Do cats sleep a lot?', 1]]);
  });

  test('a saved chat loads back as UI messages with their sources, in order, with unique ids', async () => {
    await start([{ text: 'Cats sleep a lot [1].' }, { text: 'Up to 16 hours [1].' }]);
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Do cats sleep a lot?', 'chat-2'), token)).text();
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('How long?', 'chat-2'), token)).text();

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
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'chat-del'), token)).text();
    // The agent's memory is keyed by user and thread.
    const config = { configurable: { thread_id: `${ALICE.id}:chat-del` } };
    assert.ok(await checkpointer.getTuple(config), 'memory exists before delete');

    const res = await fetch(`${app!.url}/api/ai/threads/chat-del`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 204);
    assert.equal((await getJson('/api/ai/threads/chat-del')).status, 404);
    assert.equal(await checkpointer.getTuple(config), undefined, 'memory is gone');
    assert.deepEqual((await getJson<ThreadSummary[]>('/api/ai/threads')).body, []);
  });

  test("a user sees only their own chats; the same thread id from another user is a separate chat", async () => {
    const { threads } = await start([{ text: 'Cats sleep [1].' }, { text: 'Dogs bark [2].' }]);
    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'shared-id'), token)).text();
    const bob = await tokenFor(BOB);
    assert.equal((await getJson('/api/ai/threads/shared-id', bob)).status, 404, "Alice's chat is not Bob's");
    assert.deepEqual((await getJson<ThreadSummary[]>('/api/ai/threads', bob)).body, []);
    assert.equal((await fetch(`${app!.url}/api/ai/threads/shared-id`, { method: 'DELETE', headers: { authorization: `Bearer ${bob}` } })).status, 404);

    await (await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Dogs?', 'shared-id'), bob)).text();
    assert.deepEqual((await threads.get(ALICE.id, 'shared-id'))?.turns.map((t) => t.question), ['Cats?'], "Bob's message did not go into Alice's chat");
    assert.deepEqual((await threads.get(BOB.id, 'shared-id'))?.turns.map((t) => t.question), ['Dogs?']);

    const anonymous = await fetch(`${app!.url}/api/ai/threads`);
    assert.equal(anonymous.status, 401);
    assert.equal((await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'x'))).status, 401);
  });

  test('unknown thread ids are 404, malformed ids are 400', async () => {
    await start([]);
    assert.equal((await getJson('/api/ai/threads/nope')).status, 404);
    assert.equal((await fetch(`${app!.url}/api/ai/threads/nope`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })).status, 404);
    assert.equal((await getJson('/api/ai/threads/bad%20id')).status, 400);
    assert.equal((await postJson(app!.url, '/api/ai/chat', 'POST', chatBody('Cats?', 'bad id'), token)).status, 400);
  });
});

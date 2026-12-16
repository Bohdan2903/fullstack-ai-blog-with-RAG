// POST /api/ai/chat streams the Vercel AI SDK UI message stream. Covers the protocol (headers and
// chunk order), what may reach the chat text (no structured JSON, every [n] checked even when split
// across tokens), failures as error chunks, and a client that disconnects mid-answer.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { MemorySaver } from '@langchain/langgraph';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson, readSse, streamedText, findChunk, tokenFor, ALICE } from './fakes.ts';
import type { Responder, TestApp } from './fakes.ts';

// The AI routes (except search) need a login: Alice's token.
const token = await tokenFor();

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks.' },
];

const chatBody = (text: string, threadId = 'stream-thread') => ({
  threadId,
  messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text }] }],
});

async function streamDeps(script: Responder) {
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(script);
  return {
    chat,
    deps: { chatModel: chat.chatModel, embeddings: world.embeddings, vectorStore: world.vectorStore, indexer: world.indexer, posts: world.posts, checkpointer: new MemorySaver(), threads: new MemoryThreadsRepo() },
  };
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

describe('POST /api/ai/chat', () => {
  test('the stream announces the UI message protocol and sends start, text, data-sources, finish, then [DONE]', async () => {
    const { deps } = await streamDeps(standardScript({ relevant: true, answers: [{ text: 'Cats sleep most of the day [1].' }] }));
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Tell me about cats'), token);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.equal(res.headers.get('x-vercel-ai-ui-message-stream'), 'v1');

    const { chunks } = await readSse(res);
    const types = chunks.flatMap((c) => (c === '[DONE]' ? [] : [c.type]));
    assert.equal(types[0], 'start');
    assert.ok(types.includes('text-delta'), `types: ${types.join(',')}`);
    assert.ok(types.includes('data-sources'));
    assert.equal(types.at(-1), 'finish');
    assert.equal(chunks.at(-1), '[DONE]');
    assert.match(streamedText(chunks), /Cats sleep most of the day/);
    assert.equal(findChunk(chunks, 'data-sources')?.data?.sources[0]?.postId, POSTS[0]?._id);
  });

  test('structured JSON never reaches the chat text; [n] markers are checked even when split across tokens', async () => {
    const chunks = ['Cats sleep ', '[', '9', '] and cats ', '[', '1', '].', ' Tail [7]'];
    const { deps } = await streamDeps(standardScript({ relevant: true, answers: [{ text: chunks.join(''), chunks }] }));
    app = await startApp(deps);
    const { raw, chunks: out } = await readSse(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?'), token));
    const text = streamedText(out);
    assert.doesNotMatch(raw, /\{\\?"(query|relevant)\\?"/, 'rewrite and grade JSON never reach the client');
    assert.doesNotMatch(text, /\[9\]|\[7\]/, 'unsourced markers are removed');
    assert.match(text, /\[1\]/, 'the valid [1] marker survives the token split');
    assert.equal(out.at(-1), '[DONE]');
  });

  test('a failing model yields an error chunk, not a crashed connection; a client abort stops the run and saves no turn', async (t) => {
    t.mock.method(console, 'error', (..._args: unknown[]) => {});
    const failing = await streamDeps(() => {
      throw new Error('model down');
    });
    app = await startApp(failing.deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?'), token);
    assert.equal(res.status, 200);
    const { chunks, raw } = await readSse(res);
    assert.equal(findChunk(chunks, 'error')?.errorText, 'The answer could not be generated.');
    assert.doesNotMatch(raw, /model down/, 'the raw upstream message must not reach the client');
    await app.close();

    // Abort: the answer model blocks until released; the client disconnects while it waits.
    t.mock.method(console, 'log', (..._args: unknown[]) => {});
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let answerStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      answerStarted = resolve;
    });
    const standard = standardScript({ relevant: true });
    const aborting = await streamDeps(async (call) => {
      if (call.kind === 'structured') return standard(call);
      answerStarted();
      await gate;
      return { text: 'Too late [1].' };
    });
    app = await startApp(aborting.deps);
    const client = new AbortController();
    const pending = fetch(`${app.url}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(chatBody('Cats?', 'gone')),
      signal: client.signal,
    }).then((r) => r.text());
    await started;
    client.abort();
    await pending.catch(() => {});
    await sleep(100); // let the server see the closed connection
    release();
    await sleep(200);

    assert.equal(aborting.chat.of('answer').length, 1, 'no further model calls after the abort');
    assert.deepEqual(await aborting.deps.threads.list(ALICE.id), [], 'the aborted turn is not saved');
  });
});

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { scriptedChat, standardScript, memoryWorld, baseEnv, startApp, postJson } from './fakes.js';

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks.' },
];

const chatBody = (text, threadId = 'stream-thread') => ({
  threadId,
  messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text }] }],
});

async function streamDeps(script) {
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
    },
  };
}

// Reads an SSE body into an array of parsed chunks. The final [DONE] marker is kept as the string.
async function readChunks(res) {
  const text = await res.text();
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice('data: '.length);
    out.push(payload === '[DONE]' ? '[DONE]' : JSON.parse(payload));
  }
  return { raw: text, chunks: out };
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

describe('AC-16 POST /api/ai/chat streams the AI SDK UI message stream', () => {
  test('headers announce the UI message stream v1 protocol', async () => {
    const { deps } = await streamDeps(standardScript({ relevant: true, answers: [{ text: 'Cats sleep [1].' }] }));
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Tell me about cats'));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.equal(res.headers.get('x-vercel-ai-ui-message-stream'), 'v1');
    await res.text();
  });

  test('the stream contains start, text, data-sources, finish, and ends with [DONE]', async () => {
    const { deps } = await streamDeps(standardScript({ relevant: true, answers: [{ text: 'Cats sleep most of the day [1].' }] }));
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Tell me about cats'));
    const { chunks } = await readChunks(res);

    const types = chunks.filter((c) => c !== '[DONE]').map((c) => c.type);
    assert.equal(types[0], 'start');
    assert.ok(types.includes('text-delta'), `types: ${types.join(',')}`);
    assert.ok(types.includes('data-sources'));
    assert.equal(types.at(-1), 'finish');
    assert.equal(chunks.at(-1), '[DONE]');

    const text = chunks
      .filter((c) => c !== '[DONE]' && c.type === 'text-delta')
      .map((c) => c.delta)
      .join('');
    assert.match(text, /Cats sleep most of the day/);
  });

  test('data-sources lists the posts that were used', async () => {
    const { deps } = await streamDeps(standardScript({ relevant: true, answers: [{ text: 'Cats sleep [1].' }] }));
    app = await startApp(deps);
    const { chunks } = await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?')));
    const sources = chunks.find((c) => c !== '[DONE]' && c.type === 'data-sources');
    assert.ok(sources, 'data-sources chunk exists');
    const data = sources.data;
    assert.ok(Array.isArray(data.sources) && data.sources.length >= 1);
    assert.equal(data.sources[0].postId, POSTS[0]._id);
  });

  test('the not-found turn still sends a text part with the not-found answer', async () => {
    const { deps } = await streamDeps(standardScript({ relevant: false }));
    app = await startApp(deps);
    const { chunks } = await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Dark matter?')));
    const text = chunks
      .filter((c) => c !== '[DONE]' && c.type === 'text-delta')
      .map((c) => c.delta)
      .join('');
    assert.match(text, /could not find/i);
    assert.equal(chunks.at(-1), '[DONE]');
  });

  test('structured-output JSON from rewrite and grade never reaches the chat text', async () => {
    const { deps } = await streamDeps(standardScript({ relevant: true, answers: [{ text: 'Plain answer [1].' }] }));
    app = await startApp(deps);
    const { raw } = await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?')));
    assert.doesNotMatch(raw, /\{\\?"query\\?"/);
    assert.doesNotMatch(raw, /\{\\?"relevant\\?"/);
  });

  test('every [n] marker in streamed text maps to a source (AC-10)', async () => {
    // Only one post is indexed for "cats", so [9] has no source and must not reach the client.
    const { deps } = await streamDeps(
      standardScript({ relevant: true, answers: [{ text: 'Cats sleep [1] and dogs run [9].' }] }),
    );
    app = await startApp(deps);
    const { chunks } = await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats and dogs?')));
    const text = chunks
      .filter((c) => c !== '[DONE]' && c.type === 'text-delta')
      .map((c) => c.delta)
      .join('');
    const sources = chunks.find((c) => c !== '[DONE]' && c.type === 'data-sources').data.sources;
    for (const m of text.matchAll(/\[(\d+)\]/g)) {
      const n = Number(m[1]);
      assert.ok(n >= 1 && n <= sources.length, `streamed marker [${n}] has no source`);
    }
  });

  test('a failing model yields an error chunk, not a crashed connection', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { deps } = await streamDeps(() => {
      throw new Error('model down');
    });
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?'));
    assert.equal(res.status, 200);
    const { chunks, raw } = await readChunks(res);
    const error = chunks.find((c) => c !== '[DONE]' && c.type === 'error');
    assert.ok(error, 'an error chunk is sent');
    assert.equal(error.errorText, 'The answer could not be generated.');
    assert.doesNotMatch(raw, /model down/, 'the raw upstream message must not reach the client');
  });

  test('a [n] marker split across tokens is still checked as one marker (AC-10)', async () => {
    const chunks = ['Cats sleep ', '[', '9', '] and cats ', '[', '1', '].'];
    const { deps } = await streamDeps(
      standardScript({ relevant: true, answers: [{ text: chunks.join(''), chunks }] }),
    );
    app = await startApp(deps);
    const { chunks: out, raw } = await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?')));
    const text = out
      .filter((c) => c !== '[DONE]' && c.type === 'text-delta')
      .map((c) => c.delta)
      .join('');
    assert.doesNotMatch(text, /\[9\]/, 'the unsourced [9] must not reach the client');
    assert.match(text, /\[1\]/, 'the valid [1] marker survives the token split');
    assert.doesNotMatch(raw, /\[9/);
  });

  test('a streamed marker without a source is removed even at the end of the answer', async () => {
    const chunks = ['Cats sleep', ' [', '7', ']'];
    const { deps } = await streamDeps(
      standardScript({ relevant: true, answers: [{ text: chunks.join(''), chunks }] }),
    );
    app = await startApp(deps);
    const { chunks: out } = await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?')));
    const text = out
      .filter((c) => c !== '[DONE]' && c.type === 'text-delta')
      .map((c) => c.delta)
      .join('');
    assert.doesNotMatch(text, /\[7\]/);
    assert.match(text, /Cats sleep/);
    assert.equal(out.at(-1), '[DONE]');
  });

  // AiService.chat wraps buildGraph errors in UpstreamError too (AiService.js), so a checkpointer
  // failure before the stream starts is a 502, the same as /ask.
  test('a checkpointer failure before the stream starts returns 502, like /ask', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { deps } = await streamDeps(standardScript({ relevant: true, answers: [{ text: 'x' }] }));
    const failing = Promise.reject(new Error('mongo unreachable'));
    failing.catch(() => {}); // handled here; the app awaits it later, inside the request
    app = await startApp({ ...deps, checkpointer: failing });
    const res = await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Cats?'));
    assert.equal(res.status, 502);
    assert.equal(typeof (await res.json()).message, 'string');
  });

  test('the same threadId across two streamed turns keeps memory', async () => {
    const script = standardScript({
      relevant: true,
      answers: [{ text: 'Cats sleep.' }, { text: 'They also purr.' }],
    });
    const { deps, chat } = await streamDeps(script);
    app = await startApp(deps);
    await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Tell me about cats', 'mem-thread')));
    await readChunks(await postJson(app.url, '/api/ai/chat', 'POST', chatBody('Do they purr?', 'mem-thread')));
    const second = chat.of('answer')[1];
    assert.match(second.messages.map((m) => String(m.content)).join('\n'), /Tell me about cats/);
  });
});

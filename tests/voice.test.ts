// Voice messages in the chat (src/modules/ai/voice.ts, transcribeVoice, createChatUIStream's
// listen step). Covers the checks on the uploaded audio, that the audio reaches the model exactly
// once (the transcription) and never the graph, that the transcription saves the rewrite call, and
// what is saved: the transcript and the duration, no audio. The transcription model is a
// MockLanguageModelV4 and the graph's model is scripted; nothing leaves the process.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { parseVoice, MAX_VOICE_BYTES } from '../src/modules/ai/voice.ts';
import HttpError from '../src/shared/http/HttpError.ts';
import {
  scriptedChat,
  standardScript,
  memoryWorld,
  baseEnv,
  startApp,
  postJson,
  readSse,
  streamedText,
  findChunk,
  tokenFor,
  jsonLanguageModel,
  textOfMessage,
  ALICE,
} from './fakes.ts';
import type { Responder, TestApp } from './fakes.ts';

const token = await tokenFor();

const POSTS = [
  { _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' },
  { _id: '65a000000000000000000002', author: 'Bob', title: 'Dogs', content: 'Dogs need daily walks.' },
];

const HEADERS: Record<string, number[]> = {
  webm: [0x1a, 0x45, 0xdf, 0xa3],
  ogg: [0x4f, 0x67, 0x67, 0x53],
  mp4: [0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70],
};

// A file of `size` bytes that starts the way a real recording of that format does.
function audio(format: keyof typeof HEADERS, size = 2000): Buffer {
  const bytes = Buffer.alloc(size);
  Buffer.from(HEADERS[format] ?? []).copy(bytes);
  return bytes;
}

const dataUrl = (bytes: Buffer, type = 'audio/webm;codecs=opus') => `data:${type};base64,${bytes.toString('base64')}`;

const voiceBody = (url: string, seconds: unknown = 7, threadId = 'voice-thread') => ({
  threadId,
  messages: [
    {
      id: 'u1',
      role: 'user',
      parts: [
        { type: 'file', mediaType: 'audio/webm', url },
        { type: 'data-voice', data: { seconds } },
      ],
    },
  ],
});

function statusOf(run: () => unknown): number | undefined {
  try {
    run();
  } catch (err) {
    if (err instanceof HttpError) return err.status;
    throw err;
  }
  return undefined;
}

describe('parseVoice', () => {
  test('accepts WebM, Ogg and MP4 recordings; MP4 goes to the model as audio/m4a', () => {
    assert.equal(parseVoice(dataUrl(audio('webm')), 5).mediaType, 'audio/webm');
    assert.equal(parseVoice(dataUrl(audio('ogg'), 'audio/ogg;codecs=opus'), 5).mediaType, 'audio/ogg');
    assert.equal(parseVoice(dataUrl(audio('mp4'), 'audio/mp4'), 5).mediaType, 'audio/m4a');
  });

  test('refuses other types, a body that is not that format, oversized files and non-data URLs', () => {
    assert.equal(statusOf(() => parseVoice(dataUrl(audio('webm'), 'audio/wav'), 5)), 400);
    assert.equal(statusOf(() => parseVoice(dataUrl(audio('ogg')), 5)), 400, 'an Ogg file labelled WebM');
    assert.equal(statusOf(() => parseVoice(dataUrl(audio('webm', MAX_VOICE_BYTES + 3)), 5)), 413);
    assert.equal(statusOf(() => parseVoice('https://example.com/a.webm', 5)), 400);
    assert.equal(statusOf(() => parseVoice(undefined, 5)), 400);
  });

  test('the duration from the client is clamped to 1..60 seconds', () => {
    assert.equal(parseVoice(dataUrl(audio('webm')), 999).seconds, 60);
    assert.equal(parseVoice(dataUrl(audio('webm')), -4).seconds, 1);
    assert.equal(parseVoice(dataUrl(audio('webm')), 'ten').seconds, 1);
    assert.equal(parseVoice(dataUrl(audio('webm')), 12.4).seconds, 12);
  });
});

let restoreEnv: () => void;
let app: TestApp | undefined;
beforeEach(() => {
  restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key' });
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  restoreEnv();
});

async function voiceDeps(script: Responder, heard: unknown) {
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(script);
  const languageModel = jsonLanguageModel(heard);
  return {
    chat,
    languageModel,
    deps: {
      chatModel: chat.chatModel,
      languageModel,
      embeddings: world.embeddings,
      vectorStore: world.vectorStore,
      indexer: world.indexer,
      posts: world.posts,
      checkpointer: new MemorySaver(),
      threads: new MemoryThreadsRepo(),
    },
  };
}

// The user content of one transcription call: its text and its file parts.
function transcriptionInput(call: { prompt: unknown }) {
  const messages = call.prompt as { role: string; content: unknown }[];
  const content = (messages.find((m) => m.role === 'user')?.content ?? []) as { type: string; text?: string; mediaType?: string }[];
  return {
    text: content.flatMap((c) => (c.type === 'text' ? [c.text ?? ''] : [])).join(''),
    files: content.filter((c) => c.type === 'file'),
  };
}

describe('POST /api/ai/chat with a voice message', () => {
  test('the audio is transcribed once; the graph gets the transcript and skips its rewrite call', async () => {
    const heard = { transcript: 'Tell me about cats', searchQuery: 'cats' };
    const { deps, chat, languageModel } = await voiceDeps(
      standardScript({ relevant: true, answers: [{ text: 'Cats sleep most of the day [1].' }] }),
      heard,
    );
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', voiceBody(dataUrl(audio('webm'))), token);
    assert.equal(res.status, 200);
    const { chunks } = await readSse(res);

    const transcript = findChunk(chunks, 'data-transcript')?.data as { text?: string } | undefined;
    assert.equal(transcript?.text, 'Tell me about cats');
    assert.match(streamedText(chunks), /Cats sleep most of the day/);
    assert.equal(languageModel.doGenerateCalls.length, 1, 'one transcription call');
    const input = transcriptionInput(languageModel.doGenerateCalls[0] ?? { prompt: [] });
    assert.deepEqual(input.files.map((f) => f.mediaType), ['audio/webm']);

    assert.equal(chat.of('structured').filter((c) => c.keys.includes('query')).length, 0, 'no rewrite call');
    const grade = chat.of('structured').find((c) => c.keys.includes('relevant'));
    assert.match(textOfMessage(grade?.messages.at(-1)), /Question: Tell me about cats/);
    for (const call of chat.calls) {
      const blocks = call.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
      assert.ok(!blocks.some((b) => b.type !== 'text'), 'the graph never receives the audio');
    }

    const [saved] = await deps.threads.list(ALICE.id);
    assert.equal(saved?.title, 'Tell me about cats');
    const thread = await readThread('voice-thread');
    assert.deepEqual(thread.messages[0]?.parts, [
      { type: 'data-voice', data: { seconds: 7 } },
      { type: 'text', text: 'Tell me about cats' },
    ]);
  });

  test('a follow-up voice message is transcribed with the previous messages, for its search query', async () => {
    const { deps, languageModel } = await voiceDeps(standardScript({ relevant: true }), {
      transcript: 'And how long do they sleep?',
      searchQuery: 'how long cats sleep',
    });
    app = await startApp(deps);
    const typed = { threadId: 'voice-thread', messages: [{ id: 'u0', role: 'user', parts: [{ type: 'text', text: 'Tell me about cats' }] }] };
    await readSse(await postJson(app.url, '/api/ai/chat', 'POST', typed, token));
    await readSse(await postJson(app.url, '/api/ai/chat', 'POST', voiceBody(dataUrl(audio('webm'))), token));

    const input = transcriptionInput(languageModel.doGenerateCalls[0] ?? { prompt: [] });
    assert.match(input.text, /Tell me about cats/);
    const thread = await readThread('voice-thread');
    assert.equal(thread.messages.length, 4);
    assert.deepEqual(thread.messages[0]?.parts, [{ type: 'text', text: 'Tell me about cats' }], 'the typed turn stays text');
  });

  test('silence and a refused recording end the turn with a hint; nothing is saved and the graph never runs', async (t) => {
    t.mock.method(console, 'error', (..._args: unknown[]) => {});
    const silent = await voiceDeps(standardScript({ relevant: true }), { transcript: '', searchQuery: '' });
    app = await startApp(silent.deps);
    let { chunks } = await readSse(await postJson(app.url, '/api/ai/chat', 'POST', voiceBody(dataUrl(audio('webm'))), token));
    assert.match(findChunk(chunks, 'error')?.errorText ?? '', /No speech was heard/);
    assert.equal(silent.chat.calls.length, 0);
    assert.deepEqual(await silent.deps.threads.list(ALICE.id), []);
    await app.close();

    const refused = await voiceDeps(standardScript({ relevant: true }), 'not json at all');
    app = await startApp(refused.deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', voiceBody(dataUrl(audio('webm'))), token);
    const read = await readSse(res);
    chunks = read.chunks;
    assert.match(findChunk(chunks, 'error')?.errorText ?? '', /voice message could not be understood/);
    assert.equal(refused.chat.calls.length, 0);
  });

  test('the request may be larger than other JSON bodies, up to the voice limit', async () => {
    const { deps } = await voiceDeps(standardScript({ relevant: true }), { transcript: 'Cats?', searchQuery: 'cats' });
    app = await startApp(deps);
    const large = await postJson(app.url, '/api/ai/chat', 'POST', voiceBody(dataUrl(audio('webm', 550_000))), token);
    assert.equal(large.status, 200, 'about 730 KB of JSON: over the general 512 KB limit');
    await readSse(large);
    const tooLarge = await postJson(app.url, '/api/ai/chat', 'POST', voiceBody(dataUrl(audio('webm', 700_000))), token);
    assert.equal(tooLarge.status, 413);
  });

  test('with Claude as the provider a voice message is refused with a 400', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ LLM_PROVIDER: 'anthropic' });
    const { deps, languageModel } = await voiceDeps(standardScript({ relevant: true }), { transcript: 'x', searchQuery: 'x' });
    app = await startApp(deps);
    const res = await postJson(app.url, '/api/ai/chat', 'POST', voiceBody(dataUrl(audio('webm'))), token);
    assert.equal(res.status, 400);
    assert.equal(languageModel.doGenerateCalls.length, 0);
  });
});

async function readThread(threadId: string): Promise<{ messages: { parts: unknown[] }[] }> {
  if (!app) throw new Error('no app');
  const res = await postJson(app.url, `/api/ai/threads/${threadId}`, 'GET', undefined, token);
  assert.equal(res.status, 200);
  return (await res.json()) as { messages: { parts: unknown[] }[] };
}

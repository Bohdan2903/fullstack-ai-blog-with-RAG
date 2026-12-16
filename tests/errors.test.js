// Provider failures map to clear statuses: 429 for rate limits (the Gemini free tier allows only a
// few requests per minute), 503 for an overloaded model, 502 for anything else.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { classifyAiError } from '../src/modules/ai/errors.ts';
import { baseEnv, memoryWorld, scriptedChat, startApp, postJson } from './fakes.js';

const withStatus = (message, status) => Object.assign(new Error(message), { status });

describe('classifyAiError', () => {
  test('status on the error, its cause, or the last retry', () => {
    assert.equal(classifyAiError(withStatus('x', 429)).status, 429);
    assert.equal(classifyAiError({ statusCode: 429 }).status, 429);
    assert.equal(classifyAiError(new Error('wrapped', { cause: withStatus('y', 503) })).status, 503);
    assert.equal(classifyAiError({ lastError: { statusCode: 429 } }).status, 429);
    assert.equal(classifyAiError(withStatus('overloaded', 529)).status, 503);
  });

  test('text only (stream errorText)', () => {
    assert.equal(classifyAiError('[429 Too Many Requests] You exceeded your current quota').status, 429);
    assert.equal(classifyAiError('[503 Service Unavailable] high demand').status, 503);
  });

  test('anything else is a generic 502 without upstream text', () => {
    const r = classifyAiError(new Error('model unavailable: secret detail'));
    assert.equal(r.status, 502);
    assert.doesNotMatch(r.message, /secret/);
    assert.equal(classifyAiError(withStatus('bad request', 400)).status, 502);
  });
});

describe('HTTP mapping', () => {
  let restoreEnv;
  let app;
  beforeEach(() => {
    restoreEnv = baseEnv();
  });
  afterEach(async () => {
    await app?.close();
    restoreEnv();
  });

  async function askWithFailure(error, t) {
    t.mock.method(console, 'error', () => {});
    const world = await memoryWorld([{ _id: 'p1', author: 'Ann', title: 'Cats', content: 'Cats sleep a lot.' }]);
    const chat = scriptedChat(() => {
      throw error;
    });
    app = await startApp({ ...world, chatModel: chat.chatModel, checkpointer: new MemorySaver() });
    return postJson(app.url, '/api/ai/ask', 'POST', { question: 'Do cats sleep?' });
  }

  test('a provider rate limit returns 429 with a retry hint', async (t) => {
    const res = await askWithFailure(withStatus('quota exceeded for metric ...', 429), t);
    assert.equal(res.status, 429);
    const body = await res.json();
    assert.match(body.message, /rate limit/i);
    assert.doesNotMatch(body.message, /metric/);
  });

  test('an overloaded model returns 503', async (t) => {
    const res = await askWithFailure(withStatus('high demand', 503), t);
    assert.equal(res.status, 503);
  });
});

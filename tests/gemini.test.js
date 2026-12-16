// Gemini provider (LLM_PROVIDER=gemini): config selection and the real request bodies sent to the
// Gemini API by @langchain/google-genai (the agent graph) and @ai-sdk/google (summary, tags).
// No network: fetch is replaced with a recorder that returns canned generateContent responses.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { getConfig, isAiConfigured } from '../src/modules/ai/config.ts';
import { createChatModel } from '../src/modules/ai/agent/models.ts';
import { createLanguageModel } from '../src/modules/ai/agent/languageModel.ts';
import { buildGraph, turnInput } from '../src/modules/ai/agent/graph.ts';
import { summarizePost, suggestTags } from '../src/modules/ai/agent/actions.ts';
import { baseEnv, memoryWorld } from './fakes.js';

const POSTS = [
  {
    _id: 'p1',
    author: 'Ann',
    title: 'RAG basics',
    content: 'Retrieval augmented generation (RAG) combines retrieval search with a language model.',
  },
];

function geminiResponse(parts) {
  return {
    candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
  };
}

// Structured calls (responseSchema) are answered from the schema; others take the next reply.
function recordingFetch(answers = []) {
  const calls = [];
  const queue = [...answers];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const schema = body.generationConfig?.responseSchema ?? body.generationConfig?.responseJsonSchema;
    const props = schema?.properties ?? {};
    let parts;
    if ('query' in props) parts = [{ text: '{"query":"rag retrieval"}' }];
    else if ('relevant' in props) parts = [{ text: '{"relevant":true,"needsTools":false}' }];
    else if ('summary' in props) parts = [{ text: '{"summary":"A short summary."}' }];
    else if ('tags' in props) parts = [{ text: '{"tags":["rag","search","llm"]}' }];
    else {
      parts = queue.shift();
      if (!parts) throw new Error('unexpected extra model call');
    }
    return new Response(JSON.stringify(geminiResponse(parts)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, calls };
}

describe('provider selection', () => {
  let restoreEnv;
  afterEach(() => restoreEnv());

  test('default is anthropic with claude-opus-5-5', () => {
    restoreEnv = baseEnv();
    const cfg = getConfig();
    assert.equal(cfg.provider, 'anthropic');
    assert.equal(cfg.model, 'claude-opus-5-5');
    assert.ok(createChatModel() instanceof ChatAnthropic);
  });

  test('LLM_PROVIDER=gemini uses GEMINI_API_KEY and the Gemini model', () => {
    restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', ANTHROPIC_API_KEY: undefined, GEMINI_API_KEY: 'g-key' });
    const cfg = getConfig();
    assert.equal(cfg.provider, 'gemini');
    assert.equal(cfg.model, 'gemini-flash-lite-latest');
    assert.equal(isAiConfigured(), true);
    const model = createChatModel({ effort: 'low' });
    assert.ok(model instanceof ChatGoogleGenerativeAI);
    assert.equal(model.model, 'gemini-flash-lite-latest');
    assert.equal(createLanguageModel().provider.split('.')[0], 'google');
  });

  test('gemini without GEMINI_API_KEY is not configured, even with an Anthropic key', () => {
    restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', ANTHROPIC_API_KEY: 'a-key' });
    assert.equal(isAiConfigured(), false);
  });

  test('GEMINI_MODEL overrides the model; an unknown provider falls back to anthropic', () => {
    restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'g', GEMINI_MODEL: 'gemini-2.5-flash' });
    assert.equal(getConfig().model, 'gemini-2.5-flash');
    restoreEnv();
    restoreEnv = baseEnv({ LLM_PROVIDER: 'something-else' });
    assert.equal(getConfig().provider, 'anthropic');
  });
});

describe('Gemini request bodies (LangGraph agent through ChatGoogleGenerativeAI)', () => {
  let restoreEnv;
  let realFetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    restoreEnv();
  });

  async function runGraph(answers, env = {}) {
    restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'g-key', ...env });
    const recorder = recordingFetch(answers);
    globalThis.fetch = recorder.fetch;
    const world = await memoryWorld(POSTS);
    const graph = await buildGraph({ ...world, chatModel: (opts) => createChatModel(opts), checkpointer: new MemorySaver() });
    const result = await graph.invoke(turnInput('What is RAG?'), { configurable: { thread_id: 'g1' } });
    return { result, calls: recorder.calls };
  }

  test('structured steps use responseSchema, the answer call has tools and no forced mode', async () => {
    const { result, calls } = await runGraph([[{ text: 'RAG mixes search and an LLM [1].' }]]);

    assert.equal(result.answer, 'RAG mixes search and an LLM [1].');
    assert.equal(calls.length, 2, 'grade + answer (the first message needs no rewrite)');
    for (const { url } of calls) assert.match(url, /models\/gemini-flash-lite-latest:generateContent/);
    const structured = calls.filter((c) => c.body.generationConfig?.responseSchema);
    assert.equal(structured.length, 1);
    for (const { body } of structured) assert.equal(body.generationConfig.responseMimeType, 'application/json');
    const answer = calls[1].body;
    assert.ok(answer.tools?.[0]?.functionDeclarations?.length >= 1, 'tools are declared');
    assert.notEqual(answer.toolConfig?.functionCallingConfig?.mode, 'ANY');
  });

  test('at the step limit the tools stay declared and function calling mode is NONE', async () => {
    const { result, calls } = await runGraph(
      [
        [{ functionCall: { name: 'list_posts', args: {} }, thoughtSignature: 'sig-gemini-1' }],
        [{ text: 'Here is what I found [1].' }],
      ],
      { AI_MAX_STEPS: 1 },
    );

    const answers = calls.filter((c) => !c.body.generationConfig?.responseSchema).map((c) => c.body);
    assert.equal(answers.length, 2);
    const last = answers[1];
    assert.ok(last.tools?.[0]?.functionDeclarations?.length >= 1);
    assert.equal(last.toolConfig?.functionCallingConfig?.mode, 'NONE');
    assert.ok(
      last.contents.some((c) => c.parts.some((p) => p.functionResponse)),
      'the tool result is in the history',
    );
    // Gemini 3 rejects a replayed function call without its thought signature.
    const replayedCall = last.contents
      .flatMap((c) => c.parts)
      .find((p) => p.functionCall?.name === 'list_posts');
    assert.equal(replayedCall?.thoughtSignature, 'sig-gemini-1', 'the thought signature is sent back');
    assert.equal(result.limited, true);
  });
});

describe('Gemini request bodies (AI SDK one-shot actions)', () => {
  const languageModel = (fetch) => createGoogleGenerativeAI({ apiKey: 'g-key', fetch })('gemini-flash-lite-latest');

  test('summary and tags use native JSON output', async () => {
    const { fetch, calls } = recordingFetch();
    const summary = await summarizePost(POSTS[0], { languageModel: languageModel(fetch) });
    const tags = await suggestTags(POSTS[0], { languageModel: languageModel(fetch) });

    assert.equal(summary, 'A short summary.');
    assert.deepEqual(tags, ['rag', 'search', 'llm']);
    for (const { body, url } of calls) {
      assert.match(url, /gemini-flash-lite-latest:generateContent/);
      assert.equal(body.generationConfig.responseMimeType, 'application/json');
      assert.equal(body.tools, undefined, 'no tool is used to get JSON back');
    }
  });
});

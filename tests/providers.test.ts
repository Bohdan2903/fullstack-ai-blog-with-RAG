// The model providers: configuration and selection (Anthropic by default, Gemini with its own key),
// and the real request bodies the clients send. The agent runs through the real ChatAnthropic and
// ChatGoogleGenerativeAI clients against a fake fetch that records each body and returns canned
// replies, so the check covers what reaches the provider APIs. No network.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { getConfig, isAiConfigured } from '../src/modules/ai/config.ts';
import { createChatModel } from '../src/modules/ai/agent/models.ts';
import { createLanguageModel } from '../src/modules/ai/agent/languageModel.ts';
import { buildGraph, turnInput } from '../src/modules/ai/agent/graph.ts';
import { summarizePost, suggestTags } from '../src/modules/ai/agent/actions.ts';
import { baseEnv, memoryWorld } from './fakes.ts';
import type { PostFixture } from './fakes.ts';

// Provider request bodies are arbitrary JSON; the tests read them by path.
type JsonBody = Record<string, any>;

interface Recorded {
  url: string;
  body: JsonBody;
  headers: Headers;
}

interface Reply {
  json: unknown;
}

const POSTS: PostFixture[] = [
  {
    _id: 'p1',
    author: 'Ann',
    title: 'RAG basics',
    content: 'Retrieval augmented generation (RAG) combines retrieval search with a language model.',
  },
];

let restoreEnv: () => void = () => {};
afterEach(() => restoreEnv());

describe('provider selection', () => {
  test('Anthropic by default; LLM_PROVIDER=gemini uses GEMINI_API_KEY and the Gemini model; no Gemini key means not configured', () => {
    restoreEnv = baseEnv();
    assert.equal(getConfig().provider, 'anthropic');
    assert.equal(getConfig().model, 'claude-opus-5-5');
    assert.ok(createChatModel() instanceof ChatAnthropic);

    restoreEnv();
    restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', ANTHROPIC_API_KEY: undefined, GEMINI_API_KEY: 'g-key' });
    assert.equal(getConfig().provider, 'gemini');
    assert.equal(getConfig().model, 'gemini-flash-lite-latest');
    assert.equal(isAiConfigured(), true);
    const model = createChatModel({ effort: 'low' });
    assert.ok(model instanceof ChatGoogleGenerativeAI);
    assert.equal(model.model, 'gemini-flash-lite-latest');
    const oneShot = createLanguageModel();
    assert.equal(typeof oneShot === 'string' ? '' : oneShot.provider.split('.')[0], 'google');

    restoreEnv();
    restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', ANTHROPIC_API_KEY: 'a-key' });
    assert.equal(isAiConfigured(), false, 'an Anthropic key does not configure Gemini');
  });
});

function anthropicMessage(content: unknown[], stopReason = 'end_turn') {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

function geminiResponse(parts: unknown[]) {
  return {
    candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
  };
}

// A fake fetch for both clients. Structured calls (the schema's properties tell which one) are
// answered from their schema; plain calls take the next scripted reply.
function recordingFetch(answers: Reply[], wire: 'anthropic' | 'gemini') {
  const calls: Recorded[] = [];
  const queue = [...answers];
  const fetchImpl: typeof globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body)) as JsonBody;
    calls.push({ url: String(url), body, headers: new Headers(init?.headers) });
    const props: JsonBody | undefined =
      wire === 'anthropic' ? body.output_config?.format?.schema?.properties : body.generationConfig?.responseSchema?.properties;
    const text = (t: string) => (wire === 'anthropic' ? anthropicMessage([{ type: 'text', text: t }]) : geminiResponse([{ text: t }]));
    let reply: unknown;
    if (props && 'query' in props) reply = text('{"query":"rag retrieval"}');
    else if (props && 'relevant' in props) reply = text('{"relevant":true,"needsTools":false}');
    else if (props && 'summary' in props) reply = text('{"summary":"A short summary."}');
    else if (props && 'tags' in props) reply = text('{"tags":["rag","Машинное обучение","node.js"]}');
    else {
      const next = queue.shift();
      if (!next) throw new Error('unexpected extra model call');
      reply = next.json;
    }
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: fetchImpl, calls };
}

// Opus 5.5 answers 400 for sampling parameters, disabled thinking, a budget, and a forced tool_choice.
function assertOpus55Body(body: JsonBody) {
  assert.equal(body.model, 'claude-opus-5-5');
  for (const key of ['temperature', 'top_p', 'top_k']) assert.equal(body[key], undefined, `${key} must not be sent`);
  assert.notEqual(body.thinking?.type, 'disabled', 'thinking cannot be disabled');
  assert.equal(body.thinking?.budget_tokens, undefined, 'budget_tokens is rejected');
  if (body.tool_choice !== undefined) assert.ok(['auto', 'none'].includes(body.tool_choice.type), `forced tool_choice: ${body.tool_choice.type}`);
  assert.ok(body.output_config?.effort, 'effort is set explicitly');
  const hasToolBlocks = (body.messages ?? []).some(
    (m: JsonBody) => Array.isArray(m.content) && m.content.some((b: JsonBody) => b.type === 'tool_use' || b.type === 'tool_result'),
  );
  if (hasToolBlocks) assert.ok(body.tools?.length, 'tool_use/tool_result history needs tools defined');
}

describe('Anthropic request bodies (LangGraph agent through ChatAnthropic)', () => {
  beforeEach(() => {
    restoreEnv = baseEnv();
  });

  async function graphWith(fetchImpl: typeof globalThis.fetch) {
    const world = await memoryWorld(POSTS);
    return buildGraph({
      ...world,
      chatModel: (opts) => createChatModel({ ...opts, clientOptions: { fetch: fetchImpl, maxRetries: 0 } }),
      checkpointer: new MemorySaver(),
    });
  }

  test('every call is valid for Opus 5.5; the structured grade uses native output_config.format; the answer has tools', async () => {
    const reply = anthropicMessage([
      { type: 'thinking', thinking: '', signature: 'sig-1' },
      { type: 'text', text: 'RAG mixes search and an LLM [1].' },
    ]);
    const { fetch, calls } = recordingFetch([{ json: reply }], 'anthropic');
    const graph = await graphWith(fetch);
    const result = await graph.invoke(turnInput('What is RAG?'), { configurable: { thread_id: 't-valid' } });

    assert.match(result.answer, /RAG/);
    assert.equal(calls.length, 2, 'grade + answer (the first message needs no rewrite)');
    for (const { body } of calls) assertOpus55Body(body);
    const structured = calls.filter((c) => c.body.output_config?.format);
    assert.equal(structured.length, 1, 'grade uses structured output');
    assert.equal(structured[0]?.body.output_config.format.type, 'json_schema');
    assert.equal(structured[0]?.body.tool_choice, undefined);
    assert.ok(calls.at(-1)?.body.tools?.length >= 1, 'answer call has the tools bound');
  });

  test('at the step limit the tools stay defined and tool_choice is "none"', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AI_MAX_STEPS: 1 });
    const { fetch, calls } = recordingFetch(
      [
        {
          json: anthropicMessage(
            [{ type: 'thinking', thinking: '', signature: 'sig-a' }, { type: 'tool_use', id: 'toolu_1', name: 'list_posts', input: {} }],
            'tool_use',
          ),
        },
        {
          json: anthropicMessage([
            { type: 'thinking', thinking: '', signature: 'sig-b' },
            { type: 'text', text: 'Here is what I found [1].' },
          ]),
        },
      ],
      'anthropic',
    );
    const graph = await graphWith(fetch);
    const result = await graph.invoke(turnInput('List the posts about RAG'), { configurable: { thread_id: 't-limit' } });

    const answers = calls.filter((c) => !c.body.output_config?.format).map((c) => c.body);
    assert.equal(answers.length, 2);
    for (const body of answers) assertOpus55Body(body);
    const last = answers[1];
    assert.ok(last?.tools?.length, 'tools are still defined');
    assert.deepEqual(last?.tool_choice, { type: 'none' });
    assert.ok(
      last?.messages.some((m: JsonBody) => Array.isArray(m.content) && m.content.some((b: JsonBody) => b.type === 'tool_result')),
      'the tool result is in the history',
    );
    assert.equal(result.limited, true);
  });
});

describe('Anthropic request bodies (AI SDK one-shot actions)', () => {
  test('summary uses native structured output with explicit effort; tags keep non-Latin text after normalization', async () => {
    const summaryFetch = recordingFetch([], 'anthropic');
    const summary = await summarizePost(POSTS[0]!, {
      languageModel: createAnthropic({ apiKey: 'test-key', fetch: summaryFetch.fetch })('claude-opus-5-5'),
    });
    assert.equal(summary, 'A short summary.');
    const [call] = summaryFetch.calls;
    assertOpus55Body(call!.body);
    assert.equal(call!.body.output_config.format.type, 'json_schema');
    assert.equal(call!.body.output_config.effort, 'medium');
    assert.equal(call!.body.tool_choice, undefined);
    assert.match(call!.headers.get('anthropic-beta') ?? '', /server-side-fallback-2026-07-01/);

    const tagFetch = recordingFetch([], 'anthropic');
    const tags = await suggestTags(POSTS[0]!, {
      languageModel: createAnthropic({ apiKey: 'test-key', fetch: tagFetch.fetch })('claude-opus-5-5'),
    });
    assert.deepEqual(tags, ['rag', 'машинное-обучение', 'nodejs']);
  });
});

describe('Gemini request bodies (LangGraph agent through ChatGoogleGenerativeAI)', () => {
  async function runGraph(answers: Reply[], env: Record<string, string | number> = {}) {
    restoreEnv();
    restoreEnv = baseEnv({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'g-key', ANTHROPIC_API_KEY: undefined, ...env });
    const recorder = recordingFetch(answers, 'gemini');
    const realFetch = globalThis.fetch;
    globalThis.fetch = recorder.fetch;
    try {
      const world = await memoryWorld(POSTS);
      const graph = await buildGraph({ ...world, chatModel: (opts) => createChatModel(opts), checkpointer: new MemorySaver() });
      const result = await graph.invoke(turnInput('What is RAG?'), { configurable: { thread_id: 'g1' } });
      return { result, calls: recorder.calls };
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  test('structured steps use responseSchema; the answer call declares its tools and no forced mode', async () => {
    const { result, calls } = await runGraph([{ json: geminiResponse([{ text: 'RAG mixes search and an LLM [1].' }]) }]);
    assert.equal(result.answer, 'RAG mixes search and an LLM [1].');
    assert.equal(calls.length, 2, 'grade + answer');
    for (const { url } of calls) assert.match(url, /models\/gemini-flash-lite-latest:generateContent/);
    const structured = calls.filter((c) => c.body.generationConfig?.responseSchema);
    assert.equal(structured.length, 1);
    assert.equal(structured[0]?.body.generationConfig.responseMimeType, 'application/json');
    const answer = calls[1]?.body;
    assert.ok(answer?.tools?.[0]?.functionDeclarations?.length >= 1, 'tools are declared');
    assert.notEqual(answer?.toolConfig?.functionCallingConfig?.mode, 'ANY');
  });

  test('at the step limit the tools stay declared, mode is NONE, and the thought signature is sent back', async () => {
    const { result, calls } = await runGraph(
      [
        { json: geminiResponse([{ functionCall: { name: 'list_posts', args: {} }, thoughtSignature: 'sig-gemini-1' }]) },
        { json: geminiResponse([{ text: 'Here is what I found [1].' }]) },
      ],
      { AI_MAX_STEPS: 1 },
    );
    const answers = calls.filter((c) => !c.body.generationConfig?.responseSchema).map((c) => c.body);
    assert.equal(answers.length, 2);
    const last = answers[1];
    assert.ok(last?.tools?.[0]?.functionDeclarations?.length >= 1);
    assert.equal(last?.toolConfig?.functionCallingConfig?.mode, 'NONE');
    assert.ok(last?.contents.some((c: JsonBody) => c.parts.some((p: JsonBody) => p.functionResponse)), 'the tool result is in the history');
    const replayedCall = last?.contents.flatMap((c: JsonBody) => c.parts).find((p: JsonBody) => p.functionCall?.name === 'list_posts');
    assert.equal(replayedCall?.thoughtSignature, 'sig-gemini-1', 'Gemini 3 rejects a replayed call without its signature');
    assert.equal(result.limited, true);
  });
});

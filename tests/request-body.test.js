// Checks the real HTTP request bodies that reach the Anthropic Messages API.
// The other suites use fake chat models, so they cannot see what ChatAnthropic and the AI SDK
// actually send. Here the real clients run against a fake fetch that records each body and
// returns a canned Messages response. Claude Opus 5.5 returns 400 for: sampling params,
// disabled thinking, forced tool_choice (any / named tool), and tool_use history without tools.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createChatModel } from '../src/modules/ai/agent/models.ts';
import { buildGraph, turnInput } from '../src/modules/ai/agent/graph.ts';
import { summarizePost, suggestTags } from '../src/modules/ai/agent/actions.ts';
import { baseEnv, memoryWorld } from './fakes.js';

const MODEL = 'claude-opus-5-5';

function message(content, stopReason = 'end_turn') {
  return {
    id: `msg_${Math.abs(JSON.stringify(content).length)}`,
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}

const text = (t) => ({ type: 'text', text: t });
const thinking = (sig) => ({ type: 'thinking', thinking: '', signature: sig });

// Structured-output calls are answered from their schema; plain calls take the next scripted reply.
function recordingFetch(answers) {
  const calls = [];
  const queue = [...answers];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), body, headers });
    const props = body.output_config?.format?.schema?.properties ?? {};
    let reply;
    if ('query' in props) reply = message([text('{"query":"rag retrieval"}')]);
    else if ('relevant' in props) reply = message([text('{"relevant":true,"needsTools":false}')]);
    else if ('summary' in props) reply = message([text('{"summary":"A short summary."}')]);
    else if ('tags' in props) reply = message([text('{"tags":["rag","Машинное обучение","node.js"]}')]);
    else {
      reply = queue.shift();
      if (!reply) throw new Error('unexpected extra model call');
    }
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch, calls };
}

function assertOpus55Body(body) {
  assert.equal(body.model, MODEL);
  for (const key of ['temperature', 'top_p', 'top_k']) {
    assert.equal(body[key], undefined, `${key} must not be sent`);
  }
  assert.notEqual(body.thinking?.type, 'disabled', 'thinking cannot be disabled');
  assert.equal(body.thinking?.budget_tokens, undefined, 'budget_tokens is rejected');
  if (body.tool_choice !== undefined) {
    assert.ok(['auto', 'none'].includes(body.tool_choice.type), `forced tool_choice: ${body.tool_choice.type}`);
  }
  assert.ok(body.output_config?.effort, 'effort is set explicitly');
  const hasToolBlocks = (body.messages ?? []).some(
    (m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use' || b.type === 'tool_result'),
  );
  if (hasToolBlocks) assert.ok(body.tools?.length, 'tool_use/tool_result history needs tools defined');
}

const POSTS = [
  {
    _id: 'p1',
    author: 'Ann',
    title: 'RAG basics',
    content: 'Retrieval augmented generation (RAG) combines retrieval search with a language model.',
  },
];

describe('Anthropic request bodies (LangGraph agent through ChatAnthropic)', () => {
  let restoreEnv;
  beforeEach(() => {
    restoreEnv = baseEnv();
  });
  afterEach(() => restoreEnv());

  async function graphWith(fetch) {
    const world = await memoryWorld(POSTS);
    const deps = {
      ...world,
      chatModel: (opts) => createChatModel({ ...opts, clientOptions: { fetch, maxRetries: 0 } }),
      checkpointer: new MemorySaver(),
    };
    return buildGraph(deps);
  }

  test('every call is valid for Opus 5.5, structured calls use native output_config.format', async () => {
    const { fetch, calls } = recordingFetch([message([thinking('sig-1'), text('RAG mixes search and an LLM [1].')])]);
    const graph = await graphWith(fetch);
    const result = await graph.invoke(turnInput('What is RAG?'), { configurable: { thread_id: 't-valid' } });

    assert.match(result.answer, /RAG/);
    assert.equal(calls.length, 2, 'grade + answer (the first message needs no rewrite)');
    for (const { body } of calls) assertOpus55Body(body);

    const structured = calls.filter((c) => c.body.output_config?.format);
    assert.equal(structured.length, 1, 'grade uses structured output');
    for (const { body } of structured) {
      assert.equal(body.output_config.format.type, 'json_schema');
      assert.equal(body.tool_choice, undefined);
    }
    const answer = calls.at(-1).body;
    assert.ok(answer.tools?.length >= 1, 'answer call has the tools bound');
  });

  test('second turn replays the first turn byte for byte (append-only history, thinking kept)', async () => {
    const turn1 = [thinking('sig-turn-1'), text('RAG mixes search and an LLM [1].')];
    const turn2 = [thinking('sig-turn-2'), text('It retrieves first, then generates [1].')];
    const { fetch, calls } = recordingFetch([message(turn1), message(turn2)]);
    const graph = await graphWith(fetch);
    const config = { configurable: { thread_id: 't-append' } };

    await graph.invoke(turnInput('What is RAG?'), config);
    await graph.invoke(turnInput('How does it work?'), config);

    const rewrites = calls.filter((c) => 'query' in (c.body.output_config?.format?.schema?.properties ?? {}));
    assert.equal(rewrites.length, 1, 'only the follow-up is rewritten');
    assertOpus55Body(rewrites[0].body);
    const answers = calls.filter((c) => !c.body.output_config?.format).map((c) => c.body);
    assert.equal(answers.length, 2);
    const [first, second] = answers;
    const n = first.messages.length;
    assert.deepEqual(second.messages.slice(0, n), first.messages, 'earlier messages are unchanged');
    assert.equal(second.messages[n].role, 'assistant');
    const replayed = second.messages[n].content;
    const sig = replayed.find((b) => b.type === 'thinking');
    assert.ok(sig, 'the thinking block is sent back');
    assert.equal(sig.signature, 'sig-turn-1');
    assert.equal(replayed.find((b) => b.type === 'text').text, turn1[1].text);
    assert.equal(second.messages.at(-1).role, 'user');
  });

  test('at the step limit the tools stay defined and tool_choice is "none"', async () => {
    restoreEnv();
    restoreEnv = baseEnv({ AI_MAX_STEPS: 1 });
    const { fetch, calls } = recordingFetch([
      message(
        [thinking('sig-a'), { type: 'tool_use', id: 'toolu_1', name: 'list_posts', input: {} }],
        'tool_use',
      ),
      message([thinking('sig-b'), text('Here is what I found [1].')]),
    ]);
    const graph = await graphWith(fetch);
    const result = await graph.invoke(turnInput('List the posts about RAG'), {
      configurable: { thread_id: 't-limit' },
    });

    const answers = calls.filter((c) => !c.body.output_config?.format).map((c) => c.body);
    assert.equal(answers.length, 2);
    for (const body of answers) assertOpus55Body(body);
    const last = answers[1];
    assert.ok(last.tools?.length, 'tools are still defined');
    assert.deepEqual(last.tool_choice, { type: 'none' });
    assert.ok(
      last.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')),
      'the tool result is in the history',
    );
    assert.equal(result.limited, true);
  });
});

describe('Anthropic request bodies (AI SDK one-shot actions)', () => {
  function languageModel(fetch) {
    return createAnthropic({ apiKey: 'test-key', fetch })(MODEL);
  }

  test('summary: native structured output, explicit effort, server-side fallbacks', async () => {
    const { fetch, calls } = recordingFetch([]);
    const summary = await summarizePost(POSTS[0], { languageModel: languageModel(fetch) });

    assert.equal(summary, 'A short summary.');
    assert.equal(calls.length, 1);
    const { body, headers } = calls[0];
    assertOpus55Body(body);
    assert.equal(body.output_config.format.type, 'json_schema');
    assert.equal(body.output_config.effort, 'medium');
    assert.equal(body.tool_choice, undefined);
    assert.equal(body.fallbacks, 'default');
    assert.match(headers.get('anthropic-beta') ?? '', /server-side-fallback-2026-07-01/);
  });

  test('tags: non-Latin tags survive normalization', async () => {
    const { fetch, calls } = recordingFetch([]);
    const tags = await suggestTags(POSTS[0], { languageModel: languageModel(fetch) });

    assertOpus55Body(calls[0].body);
    assert.deepEqual(tags, ['rag', 'машинное-обучение', 'nodejs']);
  });
});

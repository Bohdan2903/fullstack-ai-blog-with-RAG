// Offline test doubles and helpers. No network, no MongoDB, no model downloads.
import { once } from 'node:events';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { Embeddings } from '@langchain/core/embeddings';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { RunnableLambda } from '@langchain/core/runnables';
import { MockLanguageModelV4 } from 'ai/test';
import mongoose from 'mongoose';
import { createApp } from '../src/app.ts';
import { setAiDeps, resetAiDeps } from '../src/modules/ai/container.js';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.ts';
import { MemoryPostsRepo } from '../src/modules/ai/repos/postsRepo.ts';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { createIndexer } from '../src/modules/ai/rag/indexer.ts';
import { resetRateLimits } from '../src/modules/ai/rateLimit.ts';
import { resetUsageGuards } from '../src/modules/ai/usageGuard.ts';
import { MemoryUsageRepo } from '../src/modules/ai/repos/usageRepo.ts';

// Never let an unmocked Mongo call hang for 10 seconds: fail at once.
mongoose.set('bufferCommands', false);

const AI_ENV_KEYS = [
  'LLM_PROVIDER',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'AI_MAX_STEPS',
  'RAG_TOP_K',
  'AI_MAX_TOKENS',
  'AI_CHUNK_SIZE',
  'AI_CHUNK_OVERLAP',
  'AI_HISTORY_TURNS',
  'AI_RATE_LIMIT_PER_MINUTE',
  'AI_ENABLED',
  'AI_DAILY_LIMIT',
  'AI_QUOTA_COOLDOWN_SECONDS',
];

// Sets env values (undefined removes a key) and returns a function that restores the previous state.
export function setEnv(values) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

// Clean AI env for each test: a fake key, default limits, nothing inherited from the shell.
export function baseEnv(overrides = {}) {
  const cleared = Object.fromEntries(AI_ENV_KEYS.map((k) => [k, undefined]));
  return setEnv({ ...cleared, ANTHROPIC_API_KEY: 'test-key', ...overrides });
}

// Deterministic 384-dim bag-of-words embedding. Each word maps to a bucket, then the vector is
// L2-normalized, so cosine similarity (= dot product) reflects shared words.
export class FakeEmbeddings extends Embeddings {
  constructor() {
    super({});
    this.dimensions = 384;
  }

  vectorOf(text) {
    const v = new Array(this.dimensions).fill(0);
    for (const word of String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 0;
      for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % this.dimensions] += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    if (norm === 0) v[0] = 1;
    return norm === 0 ? v : v.map((x) => x / norm);
  }

  async embedDocuments(texts) {
    return texts.map((t) => this.vectorOf(t));
  }

  async embedQuery(text) {
    return this.vectorOf(text);
  }
}

// Chat model whose replies come from a `respond(call)` function. Every model call is recorded in
// `calls` with its kind, effort, whether tools are bound, and the input messages.
//   kind 'structured': a withStructuredOutput call. respond returns a plain object.
//   kind 'answer': an invoke on the answer model. respond returns { text?, toolCalls? }.
class ScriptedChatModel extends BaseChatModel {
  constructor({ ctx, effort, toolsBound }) {
    super({});
    this.ctx = ctx;
    this.effort = effort;
    this.toolsBound = toolsBound;
  }

  _llmType() {
    return 'scripted';
  }

  // toolsBound means "the model may call tools": tool_choice "none" keeps tools defined but off.
  bindTools(_tools, opts = {}) {
    const toolsBound = opts.tool_choice !== 'none';
    return new ScriptedChatModel({ ctx: this.ctx, effort: this.effort, toolsBound });
  }

  withStructuredOutput(schema) {
    const keys = Object.keys(schema?.shape ?? {});
    return RunnableLambda.from(async (messages) =>
      this.ctx.respond({ kind: 'structured', keys, effort: this.effort, messages, toolsBound: false }),
    );
  }

  async answerReply(messages) {
    return this.ctx.respond({ kind: 'answer', effort: this.effort, messages, toolsBound: this.toolsBound });
  }

  async _generate(messages) {
    const reply = (await this.answerReply(messages)) ?? {};
    const message = new AIMessage({
      content: reply.text ?? '',
      tool_calls: (reply.toolCalls ?? []).map((c, i) => ({
        name: c.name,
        args: c.args ?? {},
        id: c.id ?? `call_${i}`,
        type: 'tool_call',
      })),
    });
    return { generations: [{ text: reply.text ?? '', message }] };
  }

  async *_streamResponseChunks(messages) {
    const reply = (await this.answerReply(messages)) ?? {};
    if (reply.toolCalls?.length) {
      const toolCallChunks = reply.toolCalls.map((c, i) => ({
        name: c.name,
        args: JSON.stringify(c.args ?? {}),
        id: c.id ?? `call_${i}`,
        index: i,
        type: 'tool_call_chunk',
      }));
      yield new ChatGenerationChunk({
        text: reply.text ?? '',
        message: new AIMessageChunk({ content: reply.text ?? '', tool_call_chunks: toolCallChunks }),
      });
      return;
    }
    // `chunks` lets a test control token boundaries (e.g. a [n] marker split across tokens).
    const pieces = reply.chunks ?? (reply.text ?? '').split(/(?<=\s)/);
    for (const piece of pieces) {
      yield new ChatGenerationChunk({ text: piece, message: new AIMessageChunk({ content: piece }) });
    }
  }
}

export function scriptedChat(respond) {
  const calls = [];
  const ctx = {
    async respond(call) {
      calls.push(call);
      return respond(call);
    },
  };
  return {
    calls,
    chatModel: (opts = {}) => new ScriptedChatModel({ ctx, effort: opts.effort, toolsBound: false }),
    // Calls of one kind, in order.
    of: (kind) => calls.filter((c) => c.kind === kind),
  };
}

// Common script: rewrite returns the question, grade returns `relevant`, and answers come from a queue.
export function standardScript({ relevant = true, needsTools = false, answers = [] } = {}) {
  const queue = [...answers];
  return (call) => {
    if (call.kind === 'structured') {
      if (call.keys.includes('query')) return { query: lastLine(call.messages) };
      if (call.keys.includes('relevant')) return { relevant, needsTools };
      throw new Error(`unexpected structured call: ${call.keys}`);
    }
    if (queue.length === 0) return { text: 'Default answer.' };
    return queue.shift();
  };
}

function lastLine(messages) {
  const text = String(messages.at(-1)?.content ?? '');
  const match = text.match(/Latest message:\n([\s\S]*)$/);
  return match ? match[1].trim() : text;
}

export function textOfMessage(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b?.type === 'text' ? b.text : '')).join('');
}

// Language model for the Vercel AI SDK one-shot actions. `reply` is a JSON-serializable object.
export function jsonLanguageModel(reply) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }],
      finishReason: { unified: 'stop', raw: 'end_turn' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}

// Indexed in-memory world: a vector store, an indexer on top of it, and the matching posts repo.
export async function memoryWorld(posts = []) {
  const embeddings = new FakeEmbeddings();
  const vectorStore = new MemoryVectorStore();
  const indexer = createIndexer({ vectorStore, embeddings, chunkSize: 800, chunkOverlap: 100 });
  for (const p of posts) await indexer.indexPost(p);
  return {
    embeddings,
    vectorStore,
    indexer,
    posts: new MemoryPostsRepo(posts),
  };
}

// Starts createApp() on a random port with the given AI dependencies injected.
// Chat transcripts default to an in-memory repo, so no test touches MongoDB by accident.
export async function startApp(deps = {}) {
  setAiDeps({ threads: new MemoryThreadsRepo(), usage: new MemoryUsageRepo(), ...deps });
  resetRateLimits();
  resetUsageGuards();
  const server = createApp().listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      resetAiDeps();
    },
  };
}

// Stand-in for a Mongoose query: chainable (sort, skip, limit, lean) and awaitable. `calls`
// records the chain, e.g. [['sort', { _id: -1 }], ['limit', 10]]. A function result runs on await,
// so it can throw like a failing database.
export function fakeQuery(result) {
  const query = {
    calls: [],
    then(resolve, reject) {
      return Promise.resolve()
        .then(() => (typeof result === 'function' ? result() : result))
        .then(resolve, reject);
    },
  };
  for (const name of ['sort', 'skip', 'limit', 'lean']) {
    query[name] = (...args) => {
      query.calls.push([name, ...args]);
      return query;
    };
  }
  return query;
}

export function fakeMongoDoc(fields) {
  const doc = { ...fields };
  doc.toObject = () => ({ ...fields });
  return doc;
}

export async function postJson(base, path, method, body) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

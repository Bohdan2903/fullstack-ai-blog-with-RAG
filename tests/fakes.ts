// Offline test doubles and helpers. No network, no MongoDB, no model downloads.
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, ToolMessage } from '@langchain/core/messages';
import type { BaseMessage, ToolCallChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import type { ChatResult } from '@langchain/core/outputs';
import { RunnableLambda } from '@langchain/core/runnables';
import { MockLanguageModelV4 } from 'ai/test';
import mongoose from 'mongoose';
import { createApp } from '../src/app.ts';
import { setAiDeps, resetAiDeps } from '../src/modules/ai/container.ts';
import type { AiDeps } from '../src/modules/ai/container.ts';
import type { ChatModel, ChatModelFactory, ChatModelOptions, Effort } from '../src/modules/ai/agent/models.ts';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.ts';
import { createIndexer } from '../src/modules/ai/rag/indexer.ts';
import { MemoryPostsRepo } from '../src/modules/ai/repos/postsRepo.ts';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import { MemoryUsageRepo } from '../src/modules/ai/repos/usageRepo.ts';
import { resetRateLimits } from '../src/modules/ai/rateLimit.ts';
import { signAccessToken, type AuthUser } from '../src/modules/auth/tokens.ts';
import { connectPglite, type DbHandle } from '../src/modules/auth/db/client.ts';
import { setDb } from '../src/modules/auth/db/index.ts';
import { emailTokens, oauthAccounts, refreshTokens, users } from '../src/modules/auth/db/schema.ts';
import { MemoryMailer, setMailer } from '../src/shared/mail/mailer.ts';
import { drainIndexing, resetIndexJobs } from '../src/modules/posts/indexQueue.ts';
import { resetMailCap } from '../src/modules/auth/accountMail.service.ts';
import { resetUsageGuards } from '../src/modules/ai/usageGuard.ts';
import type { EmbeddingsLike } from '../src/modules/ai/types.ts';

// Never let an unmocked Mongo call hang for 10 seconds: fail at once.
mongoose.set('bufferCommands', false);

export type EnvValues = Record<string, string | number | boolean | undefined>;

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
  'AI_INDEX_RETRY_MS',
  'AI_RATE_LIMIT_PER_MINUTE',
  'AI_ENABLED',
  'AI_DAILY_LIMIT',
  'AI_USER_DAILY_LIMIT',
  'AI_QUOTA_COOLDOWN_SECONDS',
  'AUTH_RATE_LIMIT_PER_MINUTE',
  'REFRESH_TOKEN_DAYS',
  // Mail and Google: never the real ones in tests.
  'APP_URL',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'MAIL_FROM',
  'MAIL_DAILY_LIMIT',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
];

// Sets env values (undefined removes a key) and returns a function that restores the previous state.
export function setEnv(values: EnvValues): () => void {
  const previous: Record<string, string | undefined> = {};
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

export const TEST_JWT_SECRET = 'test-jwt-secret-that-is-at-least-32-characters';

// Clean env for each test: a fake AI key, a test JWT key, cheap bcrypt, default limits, nothing
// inherited from the shell.
export function baseEnv(overrides: EnvValues = {}): () => void {
  const cleared: EnvValues = Object.fromEntries(AI_ENV_KEYS.map((k) => [k, undefined]));
  return setEnv({
    ...cleared,
    ANTHROPIC_API_KEY: 'test-key',
    JWT_SECRET: TEST_JWT_SECRET,
    BCRYPT_COST: 4,
    // A failed index job is retried at once, so a retry does not slow the suite down.
    AI_INDEX_RETRY_MS: 1,
    ...overrides,
  });
}

// ---- Users and tokens ----

// Users for tests that need a caller but no database: tokens are verified without a database read.
export const ALICE: AuthUser = { id: '11111111-1111-4111-8111-111111111111', role: 'user', name: 'Alice', verified: true };
export const BOB: AuthUser = { id: '22222222-2222-4222-8222-222222222222', role: 'user', name: 'Bob', verified: true };
// Signed up, email not confirmed yet (auth/access.ts limits).
export const NEWBIE: AuthUser = { id: '44444444-4444-4444-8444-444444444444', role: 'user', name: 'Newbie', verified: false };
export const ADMIN: AuthUser = { id: '33333333-3333-4333-8333-333333333333', role: 'admin', name: 'Root', verified: true };

// A valid access token for the user, signed with the JWT_SECRET that baseEnv sets. It works
// outside a test too (e.g. at the top of a file), so the key is set just for the signing.
export async function tokenFor(user: AuthUser = ALICE): Promise<string> {
  const restore = setEnv({ JWT_SECRET: TEST_JWT_SECRET });
  try {
    return await signAccessToken(user);
  } finally {
    restore();
  }
}

// An in-memory PostgreSQL (PGlite) with the real migrations applied, installed as the app's
// database. `reset()` empties the tables between tests.
export async function startDb(): Promise<DbHandle & { reset(): Promise<void> }> {
  const handle = await connectPglite();
  setDb(handle);
  return {
    ...handle,
    async reset() {
      await handle.db.delete(refreshTokens);
      await handle.db.delete(emailTokens);
      await handle.db.delete(oauthAccounts);
      await handle.db.delete(users);
    },
    async close() {
      setDb(undefined);
      await handle.close();
    },
  };
}

// Deterministic 384-dim bag-of-words embedding. Each word maps to a bucket, then the vector is
// L2-normalized, so cosine similarity (= dot product) reflects shared words.
export class FakeEmbeddings implements EmbeddingsLike {
  readonly dimensions = 384;

  vectorOf(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 0;
      for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % this.dimensions]! += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    if (norm === 0) v[0] = 1;
    return norm === 0 ? v : v.map((x) => x / norm);
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.vectorOf(t));
  }

  async embedQuery(text: string): Promise<number[]> {
    return this.vectorOf(text);
  }
}

// One model call as the graph made it. kind 'structured' is a withStructuredOutput call (keys are
// the schema's fields); kind 'answer' is an invoke on the answer model.
export interface ScriptedCall {
  kind: 'structured' | 'answer';
  keys: string[];
  effort: Effort | undefined;
  messages: BaseMessage[];
  toolsBound: boolean;
}

export interface ScriptedToolCall {
  name: string;
  args?: Record<string, unknown>;
  id?: string;
}

// A plain reply for an answer call. `chunks` lets a test control token boundaries.
export interface AnswerReply {
  text?: string;
  chunks?: string[];
  toolCalls?: ScriptedToolCall[];
}

// For a structured call the reply is a plain object (e.g. { relevant: true }); for an answer call
// it is an AnswerReply. Returning undefined means an empty answer.
export type Responder = (call: ScriptedCall) => unknown;

interface ScriptContext {
  respond(call: ScriptedCall): Promise<unknown>;
}

function toAnswerReply(value: unknown): AnswerReply {
  // The responder's result is typed `unknown` by design; answer calls expect an AnswerReply.
  return (value ?? {}) as AnswerReply;
}

// Chat model whose replies come from the shared responder. Methods the graph uses (invoke,
// bindTools, withStructuredOutput) are implemented; the overloaded LangChain signatures are
// typed loosely because the fake only needs to be assignable to ChatModel.
class ScriptedChatModel extends BaseChatModel {
  ctx: ScriptContext;
  effort: Effort | undefined;
  toolsBound: boolean;

  constructor(ctx: ScriptContext, effort: Effort | undefined, toolsBound: boolean) {
    super({});
    this.ctx = ctx;
    this.effort = effort;
    this.toolsBound = toolsBound;
  }

  override _llmType(): string {
    return 'scripted';
  }

  // toolsBound means "the model may call tools": tool_choice "none" keeps tools defined but off.
  override bindTools(_tools: unknown, opts?: { tool_choice?: unknown }): ScriptedChatModel {
    return new ScriptedChatModel(this.ctx, this.effort, opts?.tool_choice !== 'none');
  }

  // Structured output: the schema is a zod object, so its keys are the fields the model must fill.
  // The parameter is `unknown` so the overloads of the base class accept the override.
  override withStructuredOutput(schema: unknown): any {
    const keys = Object.keys((schema as { shape?: Record<string, unknown> }).shape ?? {});
    return RunnableLambda.from(async (messages: BaseMessage[]) =>
      this.ctx.respond({ kind: 'structured', keys, effort: this.effort, messages, toolsBound: false }),
    );
  }

  async answerReply(messages: BaseMessage[]): Promise<AnswerReply> {
    const call: ScriptedCall = { kind: 'answer', keys: [], effort: this.effort, messages, toolsBound: this.toolsBound };
    return toAnswerReply(await this.ctx.respond(call));
  }

  override async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const reply = await this.answerReply(messages);
    const text = reply.text ?? '';
    const message = new AIMessage({
      content: text,
      tool_calls: (reply.toolCalls ?? []).map((c, i) => ({
        name: c.name,
        args: c.args ?? {},
        id: c.id ?? `call_${i}`,
        type: 'tool_call' as const,
      })),
    });
    return { generations: [{ text, message }] };
  }

  override async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    const reply = await this.answerReply(messages);
    const text = reply.text ?? '';
    if (reply.toolCalls?.length) {
      const toolCallChunks: ToolCallChunk[] = reply.toolCalls.map((c, i) => ({
        name: c.name,
        args: JSON.stringify(c.args ?? {}),
        id: c.id ?? `call_${i}`,
        index: i,
        type: 'tool_call_chunk',
      }));
      yield new ChatGenerationChunk({
        text,
        message: new AIMessageChunk({ content: text, tool_call_chunks: toolCallChunks }),
      });
      return;
    }
    const pieces = reply.chunks ?? text.split(/(?<=\s)/);
    for (const piece of pieces) {
      yield new ChatGenerationChunk({ text: piece, message: new AIMessageChunk({ content: piece }) });
    }
  }
}

// A chat model factory for AiDeps.chatModel, plus every call it received.
export function scriptedChat(respond: Responder) {
  const calls: ScriptedCall[] = [];
  const ctx: ScriptContext = {
    async respond(call) {
      calls.push(call);
      return respond(call);
    },
  };
  const chatModel: ChatModelFactory = (opts: ChatModelOptions = {}): ChatModel =>
    new ScriptedChatModel(ctx, opts.effort, false);
  return {
    calls,
    chatModel,
    // Calls of one kind, in order.
    of: (kind: ScriptedCall['kind']): ScriptedCall[] => calls.filter((c) => c.kind === kind),
  };
}

// Common script: the rewrite returns the question, the grade returns the given flags, and answers
// come from a queue (then a default answer).
export function standardScript({
  relevant = true,
  needsTools = false,
  answers = [],
}: { relevant?: boolean; needsTools?: boolean; answers?: AnswerReply[] } = {}): Responder {
  const queue = [...answers];
  return (call) => {
    if (call.kind === 'structured') {
      if (call.keys.includes('query')) return { query: lastLine(call.messages) };
      if (call.keys.includes('relevant')) return { relevant, needsTools };
      throw new Error(`unexpected structured call: ${call.keys.join(',')}`);
    }
    if (queue.length === 0) return { text: 'Default answer.' };
    return queue.shift();
  };
}

function lastLine(messages: BaseMessage[]): string {
  const text = textOfMessage(messages.at(-1));
  const match = text.match(/Latest message:\n([\s\S]*)$/);
  return match?.[1]?.trim() ?? text;
}

export function textOfMessage(message: BaseMessage | undefined): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b.type === 'text' && 'text' in b ? String(b.text) : '')).join('');
}

export const humanTexts = (messages: BaseMessage[]): string[] =>
  messages.filter((m) => m.type === 'human').map((m) => String(m.content));

// Tool call ids on the assistant messages, and tool_call_ids on the tool results.
export const toolCallIds = (messages: BaseMessage[]): string[] =>
  messages.flatMap((m) => (m instanceof AIMessage ? (m.tool_calls ?? []).map((c) => c.id ?? '') : []));

export const toolResultIds = (messages: BaseMessage[]): string[] =>
  messages.flatMap((m) => (m instanceof ToolMessage ? [m.tool_call_id] : []));

// Language model for the Vercel AI SDK one-shot actions. `reply` is a JSON-serializable value.
export function jsonLanguageModel(reply: unknown): MockLanguageModelV4 {
  const text = typeof reply === 'string' ? reply : JSON.stringify(reply);
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'end_turn' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}

export interface PostFixture {
  _id: string;
  author: string;
  authorId?: string;
  title: string;
  content: string;
  picture?: string | null;
  tags?: string[];
}

// Indexed in-memory world: a vector store, an indexer on top of it, and the matching posts repo.
export async function memoryWorld(posts: PostFixture[] = []) {
  const embeddings = new FakeEmbeddings();
  const vectorStore = new MemoryVectorStore();
  const indexer = createIndexer({ vectorStore, embeddings, chunkSize: 800, chunkOverlap: 100 });
  for (const p of posts) await indexer.indexPost(p);
  return { embeddings, vectorStore, indexer, posts: new MemoryPostsRepo(posts) };
}

export interface TestApp {
  url: string;
  // Every mail the app sends during the test (nothing leaves the process).
  mailer: MemoryMailer;
  close(): Promise<void>;
}

// Starts createApp() on a random port with the given AI dependencies injected.
// Chat transcripts and usage default to in-memory repos, so no test touches MongoDB by accident.
export async function startApp(deps: Partial<AiDeps> = {}): Promise<TestApp> {
  setAiDeps({ threads: new MemoryThreadsRepo(), usage: new MemoryUsageRepo(), ...deps });
  // A job left over from an earlier case would run against this app's indexer.
  resetIndexJobs();
  resetRateLimits();
  resetUsageGuards();
  const mailer = new MemoryMailer();
  setMailer(mailer);
  resetMailCap();
  const server = createApp().listen(0);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server has no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    mailer,
    async close() {
      // Index jobs run in the background (indexQueue.ts): let them finish with this app's deps.
      await drainIndexing();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      resetAiDeps();
      setMailer(undefined);
    },
  };
}

// Stand-in for a Mongoose query: chainable (sort, skip, limit, lean) and awaitable. `calls`
// records the chain, e.g. [['sort', { _id: -1 }], ['limit', 10]]. A function result runs on await,
// so it can throw like a failing database.
export interface FakeQuery<T> extends PromiseLike<T> {
  calls: unknown[][];
  sort(spec: unknown): FakeQuery<T>;
  skip(n: number): FakeQuery<T>;
  limit(n: number): FakeQuery<T>;
  lean(): FakeQuery<T>;
}

export function fakeQuery<T>(result: T | (() => T)): FakeQuery<T> {
  const calls: unknown[][] = [];
  const query: FakeQuery<T> = {
    calls,
    then(onFulfilled, onRejected) {
      return Promise.resolve()
        .then(() => (typeof result === 'function' ? (result as () => T)() : result))
        .then(onFulfilled, onRejected);
    },
    sort(spec) {
      calls.push(['sort', spec]);
      return query;
    },
    skip(n) {
      calls.push(['skip', n]);
      return query;
    },
    limit(n) {
      calls.push(['limit', n]);
      return query;
    },
    lean() {
      calls.push(['lean']);
      return query;
    },
  };
  return query;
}

// A document as Mongoose returns it: the fields plus toObject().
export function fakeMongoDoc(fields: Record<string, unknown>): Record<string, unknown> & { toObject(): Record<string, unknown> } {
  return { ...fields, toObject: () => ({ ...fields }) };
}

type AnyFn = (...args: any[]) => unknown;

// Mocks a static method of a Mongoose model. The one cast is here: Mongoose's statics have overloaded
// signatures that a test mock does not need to match.
export function mockModel(t: TestContext, model: object, method: string, impl: AnyFn) {
  return t.mock.method(model as unknown as Record<string, AnyFn>, method, impl);
}

// Sends a JSON body (or no body) to the app, with a bearer token when given.
export async function postJson(base: string, path: string, method: string, body?: unknown, token?: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// Parses a response body. The caller states the shape it expects.
export async function readJson<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

// Reads an SSE body into parsed chunks. The final [DONE] marker is kept as the string.
export async function readSse(res: Response): Promise<{ raw: string; chunks: (UiChunk | '[DONE]')[] }> {
  const raw = await res.text();
  const chunks: (UiChunk | '[DONE]')[] = [];
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice('data: '.length);
    chunks.push(payload === '[DONE]' ? '[DONE]' : (JSON.parse(payload) as UiChunk));
  }
  return { raw, chunks };
}

// The AI SDK UI message stream chunks the tests look at.
export interface UiChunk {
  type: string;
  delta?: string;
  errorText?: string;
  data?: { sources: { postId: string; title: string; author: string }[] };
}

// The text of all text-delta chunks, concatenated.
export function streamedText(chunks: (UiChunk | '[DONE]')[]): string {
  return chunks
    .flatMap((c) => (c !== '[DONE]' && c.type === 'text-delta' ? [c.delta ?? ''] : []))
    .join('');
}

// The first chunk of a given UI message type, if any.
export function findChunk(chunks: (UiChunk | '[DONE]')[], type: string): UiChunk | undefined {
  for (const c of chunks) if (c !== '[DONE]' && c.type === type) return c;
  return undefined;
}

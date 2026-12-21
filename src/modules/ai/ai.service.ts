import { getAiDeps } from './container.ts';
import { buildGraph, turnInput } from './agent/graph.ts';
import { createChatUIStream } from './agent/stream.ts';
import { summarizePost, suggestTags, transcribeVoice } from './agent/actions.ts';
import { createRetriever } from './rag/retriever.ts';
import { getConfig } from './config.ts';
import { classifyAiError } from './errors.ts';
import { noteProviderStatus } from './usageGuard.ts';
import HttpError from '../../shared/http/HttpError.ts';
import { describeError } from '../../shared/http/errorLog.ts';
import type { PostView, Source, Turn } from './types.ts';
import type { VoiceInput } from './voice.ts';

// Error from the model or an upstream provider: 429 (rate limit), 503 (overloaded) or 502. An
// HttpError, so the shared errorHandler answers it: the message is safe to show, the raw provider
// text stays in `cause` and only reaches the logs (a 502 there is logged as [error]).
export class UpstreamError extends HttpError {
  constructor(message: string, cause: unknown, status = 502) {
    super(status, message);
    this.name = 'UpstreamError';
    this.cause = cause;
  }
}

const upstream = (err: unknown): UpstreamError => {
  if (err instanceof UpstreamError) return err;
  const { status, message } = classifyAiError(err);
  noteProviderStatus(status);
  // A rate limit or an overloaded model is expected on the free tier: a plain [ai] line, which the
  // error alarm does not count. Anything else (502) is logged by errorHandler as [error].
  if (status !== 502) console.warn(`[ai] provider ${status}: ${describeError(err)}`);
  return new UpstreamError(message, err, status);
};

// One log line per AI request: route, thread, steps and duration. No post content, no key.
function logAi(route: string, { threadId, steps, startedAt }: { threadId?: string; steps?: number; startedAt: number }) {
  const ms = Date.now() - startedAt;
  console.log(`[ai] ${route} thread=${threadId ?? '-'} steps=${steps ?? '-'} ms=${ms}`);
}

// Saves a finished turn to the UI transcript. Best effort: a failure is logged and never fails
// the answer the user already has.
async function recordTurn(
  userId: string,
  threadId: string | undefined,
  turn: { question: string; answer: string; sources: Source[]; voiceSeconds?: number },
) {
  if (!threadId || !turn.answer) return;
  try {
    await getAiDeps().threads.recordTurn(userId, threadId, turn);
  } catch (err) {
    console.error('[ai] saving chat transcript failed:', err instanceof Error ? err.message : err);
  }
}

// One transcript turn as two AI SDK UI messages, so useChat can show a saved chat as is. A voice
// turn keeps no audio: its user message is the transcript plus a data-voice part with the duration.
function turnToUIMessages(threadId: string, turn: Turn, i: number) {
  const text = { type: 'text' as const, text: turn.question };
  const voice = { type: 'data-voice' as const, data: { seconds: turn.voiceSeconds ?? 0 } };
  return [
    { id: `${threadId}-u${i}`, role: 'user' as const, parts: turn.voiceSeconds ? [voice, text] : [text] },
    {
      id: `${threadId}-a${i}`,
      role: 'assistant' as const,
      parts: [
        { type: 'text' as const, text: turn.answer },
        { type: 'data-sources' as const, data: { sources: turn.sources } },
      ],
    },
  ];
}

// The agent's memory key for a user's thread. Thread ids come from the client, so the user id is
// part of the key: nobody can continue (or read) another user's conversation by sending its id.
export const memoryKey = (userId: string, threadId: string) => `${userId}:${threadId}`;

// How many of a user's chats one account deletion clears the agent memory for. A user cannot have
// more (the chat list is capped at the same number), so in practice this is "all of them".
const MAX_THREADS_PER_USER = 500;

class AiService {
  // Without a threadId the question is one-off: the graph runs without the checkpointer, so nothing
  // is stored for it. `signal` stops the run when the client disconnects.
  async ask(userId: string, question: string, threadId?: string, { signal }: { signal?: AbortSignal } = {}) {
    const startedAt = Date.now();
    let state: { steps: number; answer: string; sources: Source[] };
    try {
      const graph = await buildGraph(getAiDeps(), { memory: Boolean(threadId) });
      const config = threadId ? { configurable: { thread_id: memoryKey(userId, threadId) }, signal } : { signal };
      state = await graph.invoke(turnInput(question), config);
    } catch (err) {
      throw upstream(err);
    }
    logAi('ask', { threadId, steps: state.steps, startedAt });
    const sources = state.sources.map(({ postId, title, author }) => ({ postId, title, author }));
    await recordTurn(userId, threadId, { question, answer: state.answer, sources });
    return { answer: state.answer, sources };
  }

  // Returns a UI message stream for one chat turn. Errors after this point become `error` chunks.
  // With `voice` the question comes from the recording (voice.ts) and `question` is ignored.
  async chat(
    userId: string,
    threadId: string,
    question: string,
    { signal, voice }: { signal?: AbortSignal; voice?: VoiceInput } = {},
  ) {
    // Claude takes no audio input; only Gemini can hear a voice message.
    if (voice && getConfig().provider !== 'gemini') {
      throw new HttpError(400, 'Voice messages need the Gemini provider; type the question instead');
    }
    const startedAt = Date.now();
    let graph: Awaited<ReturnType<typeof buildGraph>>;
    try {
      graph = await buildGraph(getAiDeps());
    } catch (err) {
      throw upstream(err);
    }
    return createChatUIStream({
      graph,
      threadId: memoryKey(userId, threadId),
      question,
      signal,
      listen: voice
        ? (previous) => transcribeVoice(voice, previous, { languageModel: getAiDeps().languageModel, signal })
        : undefined,
      onDone: async ({ question: asked, steps, answer, sources }) => {
        logAi(voice ? 'chat-voice' : 'chat', { threadId, steps, startedAt });
        await recordTurn(userId, threadId, { question: asked, answer, sources, voiceSeconds: voice?.seconds });
      },
    });
  }

  async listThreads(userId: string) {
    return getAiDeps().threads.list(userId, 50);
  }

  // A saved chat as UI messages, or null if the thread is unknown.
  async getThread(userId: string, threadId: string) {
    const thread = await getAiDeps().threads.get(userId, threadId);
    if (!thread) return null;
    return {
      threadId: thread.threadId,
      title: thread.title,
      updatedAt: thread.updatedAt,
      messages: thread.turns.flatMap((turn, i) => turnToUIMessages(thread.threadId, turn, i)),
    };
  }

  // Deletes the transcript and the agent's memory for the thread. True if the transcript existed.
  async deleteThread(userId: string, threadId: string) {
    const deps = getAiDeps();
    const existed = await deps.threads.delete(userId, threadId);
    try {
      const checkpointer = await deps.checkpointer;
      await checkpointer.deleteThread(memoryKey(userId, threadId));
    } catch (err) {
      console.error('[ai] deleting agent memory failed:', err instanceof Error ? err.message : err);
    }
    return existed;
  }

  // Everything the AI side keeps about one user, for deleting their account: the saved
  // transcripts and the agent's own memory of each thread. Safe to run again - a thread that is
  // already gone is skipped - because the deletion as a whole has to be retryable
  // (docs/DATA_OWNERSHIP.md).
  async deleteUserData(userId: string): Promise<number> {
    const deps = getAiDeps();
    // The checkpoints are keyed by thread, so the list has to be read before the transcripts go.
    const threads = await deps.threads.list(userId, MAX_THREADS_PER_USER);
    for (const { threadId } of threads) {
      try {
        const checkpointer = await deps.checkpointer;
        await checkpointer.deleteThread(memoryKey(userId, threadId));
      } catch (err) {
        // The transcript still goes: a checkpoint left behind is unreachable (its key holds the
        // user id, which no longer belongs to anyone) and costs only storage.
        console.error('[ai] deleting agent memory failed:', err instanceof Error ? err.message : err);
      }
    }
    return deps.threads.deleteByUser(userId);
  }

  async summarize(post: PostView) {
    try {
      return await summarizePost(post, { languageModel: getAiDeps().languageModel });
    } catch (err) {
      throw upstream(err);
    }
  }

  async suggestTags(post: PostView) {
    try {
      return await suggestTags(post, { languageModel: getAiDeps().languageModel });
    } catch (err) {
      throw upstream(err);
    }
  }

  async search(query: string, { limit, authorId }: { limit?: number; authorId?: string } = {}) {
    const deps = getAiDeps();
    const retriever = createRetriever({ vectorStore: deps.vectorStore, embeddings: deps.embeddings });
    const hits = await retriever.search(query, { k: limit ?? getConfig().topK, authorId });
    return hits.map(({ postId, title, author, authorId: id, score, snippet }) => ({
      postId,
      title,
      author,
      authorId: id,
      score,
      snippet,
    }));
  }
}

export default new AiService();

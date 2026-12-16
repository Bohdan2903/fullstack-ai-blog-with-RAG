import { randomUUID } from 'node:crypto';
import { createUIMessageStream } from 'ai';
import { toUIMessageStream } from '@ai-sdk/langchain';
import type { AIMessageChunk } from '@langchain/core/messages';
import { turnInput, keepValidCitations, type buildGraph } from './graph.ts';
import { limitNote } from './prompts.ts';
import { getConfig } from '../config.ts';
import { classifyAiError } from '../errors.ts';
import { noteProviderStatus } from '../usageGuard.ts';
import type { Source } from '../types.ts';

type AgentGraph = Awaited<ReturnType<typeof buildGraph>>;

export interface TurnResult {
  steps: number;
  answer: string;
  sources: Source[];
}

export interface ChatStreamOptions {
  graph: AgentGraph;
  threadId: string;
  question: string;
  // Called once the answer is complete, before "finish" (not when the client aborted).
  onDone?: (turn: TurnResult) => Promise<void>;
  signal?: AbortSignal;
}

const GENERIC_ERROR = 'The answer could not be generated.';

// Rate-limit and overload errors get a specific hint; anything else stays generic.
function safeErrorText(err: unknown): string {
  const { status, message } = classifyAiError(err);
  noteProviderStatus(status);
  return status === 502 ? GENERIC_ERROR : message;
}

// LangGraph stream parts: [mode, data], or [namespace, mode, data] from subgraphs. They go to the
// adapter untouched; only the fields read here are typed.
type StreamPart = unknown[];

const sourcesOf = (sources: Source[] = []): Source[] => sources.map(({ postId, title, author }) => ({ postId, title, author }));

// Only the answer node's model tokens are shown as they are generated. The rewrite and grade calls
// use structured output, and their JSON must not leak into the chat. The sources in each state
// snapshot are recorded on the way, so [n] markers can be checked against the current sources.
async function* onlyAnswerTokens(graphStream: AsyncIterable<StreamPart>, onSources: (count: number) => void) {
  for await (const part of graphStream) {
    const [mode, data] = (part.length === 3 ? [part[1], part[2]] : part) as [string, unknown];
    if (mode === 'values') onSources((data as { sources?: unknown[] } | undefined)?.sources?.length ?? 0);
    if (mode === 'messages' && (data as [unknown, { langgraph_node?: string }?] | undefined)?.[1]?.langgraph_node !== 'agent') {
      continue;
    }
    // toUIMessageStream reads LangGraph stream parts as well as message chunks; its type names
    // only the latter.
    yield part as unknown as AIMessageChunk;
  }
}

// Drops [n] markers that point at no source (AC-10) from streamed text. A trailing "[" or "[12",
// which could still become a marker, is held back until the next token decides it.
function citationFilter(sourceCount: () => number) {
  let pending = '';
  const clean = (text: string) => keepValidCitations(text, sourceCount());
  return {
    push(delta: string) {
      pending += delta;
      const open = pending.lastIndexOf('[');
      const cut = open !== -1 && /^\[\d*$/.test(pending.slice(open)) ? open : pending.length;
      const ready = pending.slice(0, cut);
      pending = pending.slice(cut);
      return clean(ready);
    },
    flush() {
      const rest = clean(pending);
      pending = '';
      return rest;
    },
  };
}

// Runs one chat turn and returns an AI SDK UI message stream (ReadableStream of UIMessageChunk).
// Chunks: start, data-step (transient), text, tool input/output, data-sources, finish, or error.
// `signal` aborts the graph run (the client went away): no more model calls, and the turn is not saved.
export function createChatUIStream({ graph, threadId, question, onDone, signal }: ChatStreamOptions) {
  const config = { configurable: { thread_id: threadId } };
  return createUIMessageStream({
    execute: async ({ writer }) => {
      const graphStream = (await graph.stream(turnInput(question), {
        ...config,
        streamMode: ['messages', 'custom', 'values'],
        signal,
      })) as AsyncIterable<StreamPart>;
      let sourceCount = 0;
      const adapted = toUIMessageStream(
        onlyAnswerTokens(graphStream, (n) => {
          sourceCount = n;
        }),
        { sendStart: true, sendFinish: false },
      );
      const filter = citationFilter(() => sourceCount);
      let forwardedText = 0;
      const reader = adapted.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === 'text-delta') {
          const delta = filter.push(value.delta);
          if (delta) {
            forwardedText += 1;
            writer.write({ ...value, delta });
          }
        } else if (value.type === 'text-end') {
          const rest = filter.flush();
          if (rest) {
            forwardedText += 1;
            writer.write({ type: 'text-delta', id: value.id, delta: rest });
          }
          writer.write(value);
        } else if (value.type === 'error') {
          // The adapter puts the raw upstream message in errorText. Log it, send a safe text.
          console.error('AI chat stream failed:', value.errorText);
          writer.write({ type: 'error', errorText: safeErrorText(value.errorText) });
        } else {
          writer.write(value);
        }
      }

      if (signal?.aborted) return;

      const snapshot = await graph.getState(config);
      const values = (snapshot.values ?? {}) as Partial<TurnResult & { limited: boolean }>;
      if (forwardedText === 0 && values.answer) {
        // No token was streamed (not-found turns, or a model that does not stream). Send the final
        // answer as one text part, so the UI never shows an empty assistant message.
        const id = randomUUID();
        writer.write({ type: 'start-step' });
        writer.write({ type: 'text-start', id });
        writer.write({ type: 'text-delta', id, delta: values.answer });
        writer.write({ type: 'text-end', id });
        writer.write({ type: 'finish-step' });
      } else if (forwardedText > 0 && values.limited) {
        // The limit note is added as its own part, after the streamed answer text.
        const id = randomUUID();
        writer.write({ type: 'text-start', id });
        writer.write({ type: 'text-delta', id, delta: `\n\n${limitNote(getConfig().maxSteps)}` });
        writer.write({ type: 'text-end', id });
      }

      const sources = sourcesOf(values.sources);
      writer.write({ type: 'data-sources', data: { sources } });
      // Saved before "finish", so a client that refreshes its chat list on finish sees this turn.
      await onDone?.({ steps: values.steps ?? 0, answer: values.answer ?? '', sources });
      writer.write({ type: 'finish' });
    },
    onError: (err) => {
      if (signal?.aborted) {
        console.log(`[ai] chat thread=${threadId} aborted by the client`);
        return GENERIC_ERROR;
      }
      console.error('AI chat stream failed:', err instanceof Error ? err.message : err);
      return safeErrorText(err);
    },
  });
}

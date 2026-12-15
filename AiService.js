import { randomUUID } from 'node:crypto';
import { getAiDeps } from './ai/container.js';
import { buildGraph, turnInput } from './ai/graph.js';
import { createChatUIStream } from './ai/stream.js';
import { summarizePost, suggestTags } from './ai/actions.js';
import { createRetriever } from './ai/retriever.js';
import { getConfig } from './ai/config.js';

// Error from the model or an upstream provider. The controller maps it to 502.
export class UpstreamError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = 'UpstreamError';
    this.status = 502;
  }
}

const upstream = (err) => (err instanceof UpstreamError ? err : new UpstreamError('AI model request failed', err));

// One log line per AI request: route, thread, steps and duration. No post content, no key.
function logAi(route, { threadId, steps, startedAt }) {
  const ms = Date.now() - startedAt;
  console.log(`[ai] ${route} thread=${threadId ?? '-'} steps=${steps ?? '-'} ms=${ms}`);
}

class AiService {
  async ask(question, threadId) {
    const startedAt = Date.now();
    const id = threadId ?? `ask-${randomUUID()}`;
    let state;
    try {
      const graph = await buildGraph(getAiDeps());
      state = await graph.invoke(turnInput(question), { configurable: { thread_id: id } });
    } catch (err) {
      throw upstream(err);
    }
    logAi('ask', { threadId, steps: state.steps, startedAt });
    return {
      answer: state.answer,
      sources: state.sources.map(({ postId, title, author }) => ({ postId, title, author })),
    };
  }

  // Returns a UI message stream for one chat turn. Errors after this point become `error` chunks.
  async chat(threadId, question) {
    const startedAt = Date.now();
    let graph;
    try {
      graph = await buildGraph(getAiDeps());
    } catch (err) {
      throw upstream(err);
    }
    return createChatUIStream({
      graph,
      threadId,
      question,
      onDone: ({ steps }) => logAi('chat', { threadId, steps, startedAt }),
    });
  }

  async summarize(post) {
    try {
      return await summarizePost(post, { languageModel: getAiDeps().languageModel });
    } catch (err) {
      throw upstream(err);
    }
  }

  async suggestTags(post) {
    try {
      return await suggestTags(post, { languageModel: getAiDeps().languageModel });
    } catch (err) {
      throw upstream(err);
    }
  }

  async search(query, { limit, author } = {}) {
    const deps = getAiDeps();
    const retriever = createRetriever({ vectorStore: deps.vectorStore, embeddings: deps.embeddings });
    const hits = await retriever.search(query, { k: limit ?? getConfig().topK, author });
    return hits.map(({ postId, title, author: a, score, snippet }) => ({
      postId,
      title,
      author: a,
      score,
      snippet,
    }));
  }
}

export default new AiService();

import { pipeUIMessageStreamToResponse } from 'ai';
import AiService, { UpstreamError } from './AiService.js';
import { getAiDeps } from './ai/container.js';
import { getConfig } from './ai/config.js';

const OBJECT_ID = /^[a-f\d]{24}$/i;
// Thread ids come from the client (crypto.randomUUID); letters, digits, - and _ only.
const THREAD_ID = /^[\w-]{1,100}$/;

function handleError(res, err) {
  if (err instanceof UpstreamError) {
    if (err.status !== 502) console.error('AI provider error:', err.cause?.message ?? err.message);
    return res.status(err.status).json({ message: err.message });
  }
  console.error(err);
  return res.status(500).json({ message: 'Internal server error' });
}

const badRequest = (res, message) => res.status(400).json({ message });

// Aborts when the client goes away before the response is complete (closed tab, Stop button), so
// the graph makes no more model calls. Listens on `res`, not `req`: the request emits "close" as
// soon as its body has been read.
function abortOnClose(res) {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

// Text of the last user message. The server uses only this; earlier turns come from thread memory.
function lastUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content.trim();
    return (m.parts ?? [])
      .filter((p) => p?.type === 'text' && typeof p.text === 'string')
      .map((p) => p.text)
      .join('')
      .trim();
  }
  return '';
}

class AiController {
  async ask(req, res) {
    try {
      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (question.length < 1 || question.length > 1000) {
        return badRequest(res, 'question must be 1 to 1000 characters');
      }
      const { threadId } = req.body;
      if (threadId !== undefined && (typeof threadId !== 'string' || !THREAD_ID.test(threadId))) {
        return badRequest(res, 'threadId must be 1 to 100 letters, digits, - or _');
      }
      const result = await AiService.ask(question, threadId, { signal: abortOnClose(res) });
      return res.json(result);
    } catch (err) {
      return handleError(res, err);
    }
  }

  async chat(req, res) {
    try {
      const { threadId } = req.body ?? {};
      if (typeof threadId !== 'string' || !THREAD_ID.test(threadId)) {
        return badRequest(res, 'threadId is required: 1 to 100 letters, digits, - or _');
      }
      const question = lastUserText(req.body?.messages);
      if (question.length < 1 || question.length > 1000) {
        return badRequest(res, 'a user message with 1 to 1000 characters is required');
      }
      const stream = await AiService.chat(threadId, question, { signal: abortOnClose(res) });
      pipeUIMessageStreamToResponse({ response: res, stream });
      return undefined;
    } catch (err) {
      if (res.headersSent) {
        console.error(err);
        return res.end();
      }
      return handleError(res, err);
    }
  }

  async listThreads(req, res) {
    try {
      return res.json(await AiService.listThreads());
    } catch (err) {
      return handleError(res, err);
    }
  }

  async getThread(req, res) {
    try {
      const { id } = req.params;
      if (!THREAD_ID.test(id)) return badRequest(res, 'invalid thread id');
      const thread = await AiService.getThread(id);
      if (!thread) return res.status(404).json({ message: 'Thread not found' });
      return res.json(thread);
    } catch (err) {
      return handleError(res, err);
    }
  }

  async deleteThread(req, res) {
    try {
      const { id } = req.params;
      if (!THREAD_ID.test(id)) return badRequest(res, 'invalid thread id');
      const existed = await AiService.deleteThread(id);
      if (!existed) return res.status(404).json({ message: 'Thread not found' });
      return res.status(204).end();
    } catch (err) {
      return handleError(res, err);
    }
  }

  async summary(req, res) {
    try {
      const { id } = req.params;
      if (!OBJECT_ID.test(id)) return badRequest(res, 'invalid id');
      const post = await getAiDeps().posts.getById(id);
      if (!post) return res.status(404).json({ message: 'Post not found' });
      const summary = await AiService.summarize(post);
      return res.json({ summary });
    } catch (err) {
      return handleError(res, err);
    }
  }

  async tags(req, res) {
    try {
      const { id } = req.params;
      if (!OBJECT_ID.test(id)) return badRequest(res, 'invalid id');
      const post = await getAiDeps().posts.getById(id);
      if (!post) return res.status(404).json({ message: 'Post not found' });
      const tags = await AiService.suggestTags(post);
      return res.json({ tags });
    } catch (err) {
      return handleError(res, err);
    }
  }

  async search(req, res) {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length < 1 || q.length > 500) return badRequest(res, 'q must be 1 to 500 characters');
      let limit = getConfig().topK;
      if (req.query.limit !== undefined) {
        if (!/^\d+$/.test(String(req.query.limit))) return badRequest(res, 'limit must be an integer');
        limit = Number(req.query.limit);
        if (limit < 1 || limit > 10) return badRequest(res, 'limit must be between 1 and 10');
      }
      const author = typeof req.query.author === 'string' && req.query.author ? req.query.author : undefined;
      const hits = await AiService.search(q, { limit, author });
      return res.json({ query: q, hits });
    } catch (err) {
      return handleError(res, err);
    }
  }
}

export default new AiController();

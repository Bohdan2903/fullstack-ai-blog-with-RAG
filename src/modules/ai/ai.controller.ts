import type { Request, Response } from 'express';
import { pipeUIMessageStreamToResponse } from 'ai';
import AiService from './ai.service.ts';
import HttpError from '../../shared/http/HttpError.ts';
import { getAiDeps } from './container.ts';
import { getConfig } from './config.ts';
import { currentUser } from '../auth/auth.middleware.ts';

const OBJECT_ID = /^[a-f\d]{24}$/i;
// Thread ids come from the client (crypto.randomUUID); letters, digits, - and _ only.
const THREAD_ID = /^[\w-]{1,100}$/;

// Errors go to the shared errorHandler (Express 5 forwards rejected promises): an UpstreamError
// answers with its status and safe message, anything else with a logged 500 (503 if a database is
// down). After the chat stream has started, errorHandler logs and ends the response.
const badRequest = (message: string) => new HttpError(400, message);

// Aborts when the client goes away before the response is complete (closed tab, Stop button), so
// the graph makes no more model calls. Listens on `res`, not `req`: the request emits "close" as
// soon as its body has been read.
function abortOnClose(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

// Text of the last user message. The server uses only this; earlier turns come from thread memory.
// The body is untrusted JSON, so every field is checked before use.
type IncomingMessage = { role?: unknown; content?: unknown; parts?: unknown };
type TextPart = { type: 'text'; text: string };
const isTextPart = (p: unknown): p is TextPart =>
  typeof p === 'object' && p !== null && (p as TextPart).type === 'text' && typeof (p as TextPart).text === 'string';

function lastUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as IncomingMessage | null | undefined;
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content.trim();
    const parts: unknown[] = Array.isArray(m.parts) ? m.parts : [];
    return parts
      .filter(isTextPart)
      .map((p) => p.text)
      .join('')
      .trim();
  }
  return '';
}

type IdParams = { id: string };

class AiController {
  async ask(req: Request, res: Response) {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (question.length < 1 || question.length > 1000) {
      throw badRequest('question must be 1 to 1000 characters');
    }
    const { threadId } = req.body;
    if (threadId !== undefined && (typeof threadId !== 'string' || !THREAD_ID.test(threadId))) {
      throw badRequest('threadId must be 1 to 100 letters, digits, - or _');
    }
    const result = await AiService.ask(currentUser(req).id, question, threadId, { signal: abortOnClose(res) });
    return res.json(result);
  }

  async chat(req: Request, res: Response) {
    const { threadId } = req.body ?? {};
    if (typeof threadId !== 'string' || !THREAD_ID.test(threadId)) {
      throw badRequest('threadId is required: 1 to 100 letters, digits, - or _');
    }
    const question = lastUserText(req.body?.messages);
    if (question.length < 1 || question.length > 1000) {
      throw badRequest('a user message with 1 to 1000 characters is required');
    }
    const stream = await AiService.chat(currentUser(req).id, threadId, question, { signal: abortOnClose(res) });
    pipeUIMessageStreamToResponse({ response: res, stream });
  }

  async listThreads(req: Request, res: Response) {
    return res.json(await AiService.listThreads(currentUser(req).id));
  }

  async getThread(req: Request<IdParams>, res: Response) {
    const { id } = req.params;
    if (!THREAD_ID.test(id)) throw badRequest('invalid thread id');
    const thread = await AiService.getThread(currentUser(req).id, id);
    if (!thread) throw new HttpError(404, 'Thread not found');
    return res.json(thread);
  }

  async deleteThread(req: Request<IdParams>, res: Response) {
    const { id } = req.params;
    if (!THREAD_ID.test(id)) throw badRequest('invalid thread id');
    const existed = await AiService.deleteThread(currentUser(req).id, id);
    if (!existed) throw new HttpError(404, 'Thread not found');
    return res.status(204).end();
  }

  async summary(req: Request<IdParams>, res: Response) {
    const { id } = req.params;
    if (!OBJECT_ID.test(id)) throw badRequest('invalid id');
    const post = await getAiDeps().posts.getById(id);
    if (!post) throw new HttpError(404, 'Post not found');
    const summary = await AiService.summarize(post);
    return res.json({ summary });
  }

  async tags(req: Request<IdParams>, res: Response) {
    const { id } = req.params;
    if (!OBJECT_ID.test(id)) throw badRequest('invalid id');
    const post = await getAiDeps().posts.getById(id);
    if (!post) throw new HttpError(404, 'Post not found');
    const tags = await AiService.suggestTags(post);
    return res.json({ tags });
  }

  async search(req: Request, res: Response) {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 1 || q.length > 500) throw badRequest('q must be 1 to 500 characters');
    let limit = getConfig().topK;
    if (req.query.limit !== undefined) {
      if (!/^\d+$/.test(String(req.query.limit))) throw badRequest('limit must be an integer');
      limit = Number(req.query.limit);
      if (limit < 1 || limit > 10) throw badRequest('limit must be between 1 and 10');
    }
    // By user id: display names are not unique, so a name filter could be matched by anyone.
    const rawAuthorId = req.query.authorId;
    if (rawAuthorId !== undefined && (typeof rawAuthorId !== 'string' || !/^[\w-]{1,64}$/.test(rawAuthorId))) {
      throw badRequest('authorId must be a user id');
    }
    const hits = await AiService.search(q, { limit, authorId: rawAuthorId || undefined });
    return res.json({ query: q, hits });
  }
}

export default new AiController();

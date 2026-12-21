import type { Request, Response } from 'express';
import { pipeUIMessageStreamToResponse } from 'ai';
import AiService from './ai.service.ts';
import HttpError from '../../shared/http/HttpError.ts';
import { getAiDeps } from './container.ts';
import { getConfig } from './config.ts';
import { currentUser } from '../auth/auth.middleware.ts';
import { parseVoice, type VoiceInput } from './voice.ts';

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

// The last user message: its text, or the voice file it carries (voice.ts). The server uses only
// this message; earlier turns come from thread memory. The body is untrusted JSON, so every field
// is checked before use.
type IncomingMessage = { role?: unknown; content?: unknown; parts?: unknown };
type TextPart = { type: 'text'; text: string };
type FilePart = { type: 'file'; url: string };
type VoicePart = { type: 'data-voice'; data?: { seconds?: unknown } };
const partOfType = <T>(type: string) => (p: unknown): p is T =>
  typeof p === 'object' && p !== null && (p as { type?: unknown }).type === type;
const isTextPart = (p: unknown): p is TextPart => partOfType<TextPart>('text')(p) && typeof p.text === 'string';

function lastUserMessage(messages: unknown): { text: string; voice?: VoiceInput } {
  if (!Array.isArray(messages)) return { text: '' };
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as IncomingMessage | null | undefined;
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return { text: m.content.trim() };
    const parts: unknown[] = Array.isArray(m.parts) ? m.parts : [];
    const file = parts.find(partOfType<FilePart>('file'));
    if (file) {
      const seconds = parts.find(partOfType<VoicePart>('data-voice'))?.data?.seconds;
      return { text: '', voice: parseVoice(file.url, seconds) };
    }
    const text = parts
      .filter(isTextPart)
      .map((p) => p.text)
      .join('')
      .trim();
    return { text };
  }
  return { text: '' };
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
    const { text: question, voice } = lastUserMessage(req.body?.messages);
    if (!voice && (question.length < 1 || question.length > 1000)) {
      throw badRequest('a user message with 1 to 1000 characters or a voice message is required');
    }
    const stream = await AiService.chat(currentUser(req).id, threadId, question, { signal: abortOnClose(res), voice });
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

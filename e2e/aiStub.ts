import type { Page, Route } from '@playwright/test';

// The AI endpoints, answered in the browser so no request reaches a model (CLAUDE.md: a check
// never spends quota) and CI does not depend on what a model happens to answer.
//
// The stub keeps the saved chats of one page in memory and speaks the same shapes as the server:
//   POST /api/ai/chat        the AI SDK UI message stream (src/modules/ai/agent/stream.ts)
//   GET  /api/ai/threads     ThreadSummary[] (docs/ai/API_CONTRACT.md)
//   GET  /api/ai/threads/:id { threadId, title, updatedAt, messages } with UI messages
//   DELETE /api/ai/threads/:id
// Everything else - sign-up, login, posts - goes to the real backend.
// A voice message (a file part) is "heard" as StubAnswer.transcript, the way the server sends what
// the model heard as a data-transcript part and saves it as the turn's question.

export interface StubSource {
  postId: string;
  title: string;
  author: string;
}

export interface StubAnswer {
  text: string;
  sources?: StubSource[];
  // What a voice message is heard as.
  transcript?: string;
}

// A voice message as the page uploaded it.
export interface StubVoice {
  mediaType: string;
  bytes: number;
  seconds: number;
}

interface StoredTurn {
  question: string;
  answer: string;
  sources: StubSource[];
  voiceSeconds?: number;
}

interface StoredThread {
  threadId: string;
  title: string;
  updatedAt: string;
  turns: StoredTurn[];
}

const TITLE_LENGTH = 80;

// Same rule as the server (repos/threadsRepo.ts): the first question becomes the chat's title.
function titleOf(question: string): string {
  const text = question.replace(/\s+/g, ' ').trim();
  return text.length > TITLE_LENGTH ? `${text.slice(0, TITLE_LENGTH - 1)}…` : text;
}

// One SSE event per chunk, in the order src/modules/ai/agent/stream.ts writes them.
function uiMessageStream(answer: StubAnswer, heard?: string): string {
  const id = 'stub-text-1';
  const chunks: unknown[] = [
    ...(heard === undefined ? [] : [{ type: 'data-transcript', data: { text: heard } }]),
    { type: 'start' },
    { type: 'start-step' },
    { type: 'text-start', id },
    { type: 'text-delta', id, delta: answer.text },
    { type: 'text-end', id },
    { type: 'finish-step' },
    { type: 'data-sources', data: { sources: answer.sources ?? [] } },
    { type: 'finish' },
  ];
  return `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`;
}

interface StubPart {
  type?: string;
  text?: string;
  url?: string;
  data?: { seconds?: number };
}

const messagesOf = (body: unknown) => (body as { messages?: { role?: string; parts?: StubPart[] }[] }).messages ?? [];

// The last user message of the request body the AI SDK sends: its text, or its voice recording.
function lastUserMessage(body: unknown): { text: string; voice?: StubVoice } {
  const last = messagesOf(body).filter((m) => m.role === 'user').at(-1);
  const parts = last?.parts ?? [];
  const file = parts.find((p) => p.type === 'file');
  const match = /^data:([^;,]+)[^,]*;base64,(.*)$/.exec(file?.url ?? '');
  if (match) {
    const seconds = parts.find((p) => p.type === 'data-voice')?.data?.seconds ?? 0;
    return { text: '', voice: { mediaType: match[1] ?? '', bytes: Buffer.from(match[2] ?? '', 'base64').length, seconds } };
  }
  const text = parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join('');
  return { text };
}

const threadIdOf = (url: string) => decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

export interface AiStub {
  // What the next answer says. Change it between turns to script a conversation.
  setAnswer(answer: StubAnswer): void;
  // The questions the page has asked, in order; a voice message counts as its transcript.
  questions(): string[];
  // The voice messages the page has uploaded, in order.
  voices(): StubVoice[];
  // How many messages each chat request carried.
  messageCounts(): number[];
}

// Installs the stub on a page. `answer` is what the agent replies until setAnswer changes it.
export async function stubAi(page: Page, answer: StubAnswer): Promise<AiStub> {
  const threads = new Map<string, StoredThread>();
  const asked: string[] = [];
  const voices: StubVoice[] = [];
  const counts: number[] = [];
  let reply = answer;

  await page.route('**/api/ai/chat', async (route) => {
    const body: unknown = route.request().postDataJSON();
    counts.push(messagesOf(body).length);
    const { text, voice } = lastUserMessage(body);
    const heard = voice ? (reply.transcript ?? 'Voice question') : undefined;
    const question = heard ?? text;
    asked.push(question);
    if (voice) voices.push(voice);
    const threadId = String((body as { threadId?: string }).threadId ?? 'stub-thread');
    // The server saves the turn before it writes "finish", so the chat list is up to date by the
    // time the client refreshes it; the stub saves it here for the same reason.
    const thread = threads.get(threadId) ?? { threadId, title: titleOf(question), updatedAt: '', turns: [] };
    thread.turns.push({ question, answer: reply.text, sources: reply.sources ?? [], voiceSeconds: voice?.seconds });
    thread.updatedAt = new Date().toISOString();
    threads.set(threadId, thread);
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        'x-vercel-ai-ui-message-stream': 'v1',
        'cache-control': 'no-cache',
      },
      body: uiMessageStream(reply, heard),
    });
  });

  // The list, and one chat with its turns rebuilt as UI messages (ai.service.ts turnToUIMessages).
  await page.route('**/api/ai/threads', async (route) => {
    const list = [...threads.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((t) => ({ threadId: t.threadId, title: t.title, updatedAt: t.updatedAt, turnCount: t.turns.length }));
    await json(route, 200, list);
  });

  await page.route('**/api/ai/threads/*', async (route) => {
    const id = threadIdOf(route.request().url());
    const thread = threads.get(id);
    if (!thread) return json(route, 404, { message: 'Thread not found' });
    if (route.request().method() === 'DELETE') {
      threads.delete(id);
      return route.fulfill({ status: 204, body: '' });
    }
    return json(route, 200, {
      threadId: thread.threadId,
      title: thread.title,
      updatedAt: thread.updatedAt,
      messages: thread.turns.flatMap((turn, i) => [
        {
          id: `${thread.threadId}-u${i}`,
          role: 'user',
          parts: [
            ...(turn.voiceSeconds ? [{ type: 'data-voice', data: { seconds: turn.voiceSeconds } }] : []),
            { type: 'text', text: turn.question },
          ],
        },
        {
          id: `${thread.threadId}-a${i}`,
          role: 'assistant',
          parts: [
            { type: 'text', text: turn.answer },
            { type: 'data-sources', data: { sources: turn.sources } },
          ],
        },
      ]),
    });
  });

  return {
    setAnswer(next: StubAnswer) {
      reply = next;
    },
    questions: () => [...asked],
    voices: () => [...voices],
    messageCounts: () => [...counts],
  };
}

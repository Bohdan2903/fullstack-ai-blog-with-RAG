import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import type { DynamicToolUIPart, ToolUIPart, UIMessage } from 'ai';
import { ErrorBox } from '../components/Status';
import { ApiError, deleteThread, getThread, listThreads, toError } from '../api';
import { authorizedFetch } from '../auth/session';
import { useAuth } from '../auth/useAuth';
import type { Source, ThreadSummary } from '../types';
import { canRecordVoice, formatSeconds, MAX_VOICE_SECONDS, useVoiceRecorder } from '../useVoiceRecorder';
import type { RecordedVoice } from '../useVoiceRecorder';

// The chat transport's fetch: sends the Bearer token and refreshes once on 401 (authorizedFetch).
// Throws with the server's { message } on other HTTP errors (e.g. 503 when no API key is set).
async function checkedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await authorizedFetch(input, init);
  if (!res.ok) {
    const body: unknown = await res.clone().json().catch(() => null);
    const message = typeof body === 'object' && body !== null && 'message' in body ? body.message : undefined;
    throw new Error(typeof message === 'string' && message ? message : `Request failed (${res.status})`);
  }
  return res;
}

// Progress of the agent graph, sent as transient "data-step" parts (API_CONTRACT 2.2).
interface ProgressStep {
  node: string;
  status: string; // "running" | "done" in practice
}

// Keyed on the user: another user's chats and thread list never show after a login change.
export default function AskPage() {
  const { user } = useAuth();
  return <AskWorkspace key={user?.id ?? 'anonymous'} />;
}

// /ask is a new chat, /ask/:threadId a saved one. A new chat gets its id up front; after its first
// answer is saved the URL switches to /ask/:id without remounting, so the chat survives a reload.
function AskWorkspace() {
  const { threadId: routeId } = useParams();
  const navigate = useNavigate();
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  // The draft that has become a saved chat. A ref, not state: the navigation to /ask/:id renders
  // later than a state update would, and a render in between with a new draft id would remount the
  // chat and drop what only the browser has (a voice message's recording). Back on "/ask", the
  // saved draft is replaced by a fresh one during that render.
  const savedDraftId = useRef<string | null>(null);
  if (!routeId && draftId === savedDraftId.current) setDraftId(crypto.randomUUID());
  const threadId = routeId ?? draftId;

  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [listError, setListError] = useState<Error | null>(null);
  const refresh = useCallback(() => {
    listThreads().then(
      (list) => {
        setThreads(list);
        setListError(null);
      },
      (err: unknown) => setListError(toError(err)),
    );
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  function newChat() {
    setDraftId(crypto.randomUUID());
    navigate('/ask');
  }

  const onTurnSaved = useCallback(
    (id: string) => {
      if (!routeId) {
        savedDraftId.current = id; // the next "/ask" visit starts fresh
        navigate(`/ask/${id}`, { replace: true });
      }
      refresh();
    },
    [routeId, navigate, refresh],
  );

  async function remove(id: string) {
    if (!window.confirm('Delete this chat? The agent will also forget it.')) return;
    try {
      await deleteThread(id);
    } catch (err) {
      // A chat that is already gone is removed from the list all the same.
      if (!(err instanceof ApiError && err.status === 404)) {
        setListError(toError(err));
        return;
      }
    }
    if (id === threadId) newChat();
    refresh();
  }

  return (
    <section className="grid items-start gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
      <aside className="threads md:sticky md:top-20 flex flex-col gap-3">
        <button type="button" className="button w-full" onClick={newChat}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          New chat
        </button>
        <ThreadList threads={threads} activeId={threadId} onDelete={remove} />
        <ErrorBox error={listError} />
      </aside>
      <div className="min-w-0">
        <h1>Ask the blog</h1>
        <p className="meta mt-1 mb-5">The answer is written from the posts, and cites the ones it used.</p>
        <ChatLoader key={threadId} threadId={threadId} isSaved={Boolean(routeId)} onTurnSaved={onTurnSaved} />
      </div>
    </section>
  );
}

interface ThreadListProps {
  threads: ThreadSummary[];
  activeId: string;
  onDelete: (id: string) => void;
}

function ThreadList({ threads, activeId, onDelete }: ThreadListProps) {
  if (threads.length === 0) return <p className="meta px-1">No saved chats yet.</p>;
  return (
    <ul className="thread-list">
      {threads.map((t) => (
        <li key={t.threadId} className={t.threadId === activeId ? 'active' : ''}>
          <Link to={`/ask/${t.threadId}`} title={t.title}>
            <span className="thread-title">{t.title}</span>
            <span className="meta truncate text-xs">
              {new Date(t.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} ·{' '}
              {t.turnCount} {t.turnCount === 1 ? 'question' : 'questions'}
            </span>
          </Link>
          <button
            type="button"
            className="thread-delete"
            aria-label={`Delete chat: ${t.title}`}
            onClick={() => onDelete(t.threadId)}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

interface ChatLoaderProps {
  threadId: string;
  isSaved: boolean;
  onTurnSaved: (id: string) => void;
}

// Loads a saved chat once (the component is keyed on threadId), then hands it to useChat.
function ChatLoader({ threadId, isSaved, onTurnSaved }: ChatLoaderProps) {
  const [initial, setInitial] = useState<UIMessage[] | null>(isSaved ? null : []);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!isSaved) return undefined;
    let alive = true;
    getThread(threadId).then(
      (thread) => {
        if (alive) setInitial(thread.messages);
      },
      (err: unknown) => {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 404) setInitial([]); // unknown id: start it as a new chat
        else setError(toError(err));
      },
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) return <ErrorBox error={error} />;
  if (initial === null) return <p className="status">Loading chat…</p>;
  return <ChatSession threadId={threadId} initialMessages={initial} onTurnSaved={onTurnSaved} />;
}

function isProgressStep(data: unknown): data is ProgressStep {
  if (typeof data !== 'object' || data === null) return false;
  const { node, status } = data as Partial<ProgressStep>;
  // Only "node" is needed to show a step; the status is shown as given.
  return typeof node === 'string' && typeof status === 'string';
}

interface ChatSessionProps {
  threadId: string;
  initialMessages: UIMessage[];
  onTurnSaved: (id: string) => void;
}

function ChatSession({ threadId, initialMessages, onTurnSaved }: ChatSessionProps) {
  const [input, setInput] = useState('');
  const [steps, setSteps] = useState<ProgressStep[]>([]);
  const [voiceError, setVoiceError] = useState<Error | null>(null);
  const [voiceAvailable] = useState(canRecordVoice);

  // Only the new message is sent: the server reads the last user message and keeps the history
  // itself, and an earlier voice message would otherwise be uploaded again with every question.
  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/ai/chat',
        body: { threadId },
        fetch: checkedFetch,
        prepareSendMessagesRequest: ({ id, messages, body, trigger, messageId }) => ({
          body: { ...body, id, messages: messages.slice(-1), trigger, messageId },
        }),
      }),
    [threadId],
  );

  const { messages, sendMessage, status, error, stop } = useChat({
    id: threadId,
    messages: initialMessages,
    transport,
    // The server saves the turn before the stream finishes; refresh the list and the URL.
    onFinish: ({ isError, isAbort, isDisconnect }) => {
      if (!isError && !isAbort && !isDisconnect) onTurnSaved(threadId);
    },
    // Transient graph progress ("data-step") is not stored in messages; it arrives here.
    onData: (part) => {
      if (part.type === 'data-step' && isProgressStep(part.data)) {
        const step = part.data;
        setSteps((list) => [...list, step]);
      }
    },
  });

  const busy = status === 'submitted' || status === 'streaming';

  function sendVoice(voice: RecordedVoice) {
    setSteps([]);
    setVoiceError(null);
    sendMessage({
      parts: [
        { type: 'file', mediaType: voice.mediaType, url: voice.url },
        { type: 'data-voice', data: { seconds: Math.round(voice.seconds) } },
      ],
    });
  }

  const recorder = useVoiceRecorder({ onRecorded: sendVoice, onError: setVoiceError });

  function onSubmit(e: SyntheticEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setSteps([]);
    sendMessage({ text });
    setInput('');
  }

  return (
    <>
      <div className="card chat grid max-h-[62vh] min-h-72 gap-4 overflow-y-auto p-5">
        {messages.length === 0 && (
          <p className="empty self-center text-center">
            Ask a question about the blog.<br />The answer cites the posts it came from.
          </p>
        )}
        {messages.map((m, i) => (
          <Message key={m.id} message={m} heard={transcriptOf(messages[i + 1])} />
        ))}
        {busy && <StepList steps={steps} />}
        {status === 'submitted' && <p className="status py-0">Thinking…</p>}
      </div>

      <ErrorBox error={voiceError ?? error} />

      {recorder.recording ? (
        <div className="chat-input recording mt-3 flex items-center gap-3" role="status">
          <span className="recording-dot" aria-hidden="true" />
          <span className="flex-1 text-sm">
            Recording <span className="tabular-nums">{formatSeconds(recorder.elapsed)}</span>
            <span className="meta"> / {formatSeconds(MAX_VOICE_SECONDS)}</span>
          </span>
          <button type="button" className="button secondary" onClick={recorder.cancel}>Cancel</button>
          <button type="button" className="button" onClick={recorder.finish}>Send voice</button>
        </div>
      ) : (
        <form className="chat-input mt-3 flex items-end gap-2" onSubmit={onSubmit}>
          <textarea
            rows={2}
            className="flex-1 resize-y"
            placeholder="Ask about the posts…"
            maxLength={1000}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                onSubmit(e);
              }
            }}
          />
          {voiceAvailable && !busy && (
            <button
              type="button"
              className="button secondary mic-button"
              aria-label="Record a voice message"
              title="Record a voice message"
              onClick={() => {
                setVoiceError(null);
                recorder.start();
              }}
            >
              <MicrophoneIcon />
            </button>
          )}
          {busy ? (
            <button type="button" className="button secondary" onClick={() => stop()}>Stop</button>
          ) : (
            <button type="submit" className="button" disabled={!input.trim()}>Send</button>
          )}
        </form>
      )}
    </>
  );
}

function MicrophoneIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

const STEP_LABELS: Record<string, string> = {
  listen: 'Listening to the voice message',
  rewrite: 'Rewriting the question',
  retrieve: 'Searching posts',
  grade: 'Checking relevance',
  answer: 'Writing the answer',
  not_found: 'No relevant posts found',
};

function StepList({ steps }: { steps: ProgressStep[] }) {
  if (steps.length === 0) return null;
  // Keep the latest status per node, in first-seen order.
  const byNode = new Map<string, ProgressStep>();
  steps.forEach((s) => byNode.set(s.node, s));
  return (
    <ul className="text-muted m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs">
      {[...byNode.values()].map((s) => (
        <li key={s.node} className={s.status === 'running' ? 'text-accent' : undefined}>
          {s.status === 'running' ? '…' : '✓'} {STEP_LABELS[s.node] || s.node}
        </li>
      ))}
    </ul>
  );
}

type MessagePart = UIMessage['parts'][number];

// Tool calls are typed "tool-<name>" (or "dynamic-tool" for tools unknown at compile time).
function isToolPart(part: MessagePart): part is ToolUIPart | DynamicToolUIPart {
  return part.type === 'dynamic-tool' || part.type.startsWith('tool-');
}

// The sources of a "data-sources" part. The data is untrusted JSON from the server.
function sourcesOf(data: unknown): Source[] {
  if (typeof data === 'object' && data !== null && 'sources' in data && Array.isArray(data.sources)) {
    return data.sources as Source[]; // shape from API_CONTRACT 2.2, not checked field by field
  }
  return [];
}

// What the model heard in a voice message: the data-transcript part of the answer that follows it.
function transcriptOf(next: UIMessage | undefined): string | undefined {
  const part = next?.role === 'assistant' ? next.parts.find((p) => p.type === 'data-transcript') : undefined;
  const data: unknown = part && 'data' in part ? part.data : undefined;
  return typeof data === 'object' && data !== null && 'text' in data && typeof data.text === 'string' ? data.text : undefined;
}

// The seconds of a "data-voice" part, or null for a typed message.
function voiceSecondsOf(message: UIMessage): number | null {
  const part = message.parts.find((p) => p.type === 'data-voice');
  const data: unknown = part && 'data' in part ? part.data : undefined;
  if (typeof data !== 'object' || data === null) return null;
  return 'seconds' in data && typeof data.seconds === 'number' ? data.seconds : 0;
}

// A voice message shows its recording while the chat is open (a saved chat keeps no audio) and
// what the model heard: the live transcript, or the saved one, which is the message text.
function VoiceBubble({ message, seconds, heard }: { message: UIMessage; seconds: number; heard?: string }) {
  const audio = message.parts.find((p) => p.type === 'file');
  const saved = message.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' ');
  const transcript = heard ?? saved;
  return (
    <div className="bubble user voice">
      <p className="voice-label">
        <MicrophoneIcon /> Voice message{seconds > 0 && ` · ${formatSeconds(seconds)}`}
      </p>
      {audio?.type === 'file' && <audio className="voice-audio" controls preload="metadata" src={audio.url} />}
      {transcript && <p className="voice-transcript">“{transcript}”</p>}
    </div>
  );
}

function Message({ message, heard }: { message: UIMessage; heard?: string }) {
  if (message.role === 'user') {
    const seconds = voiceSecondsOf(message);
    if (seconds !== null) return <VoiceBubble message={message} seconds={seconds} heard={heard} />;
    return (
      <div className="bubble user">
        {message.parts.map((p, i) => (p.type === 'text' ? <p key={i}>{p.text}</p> : null))}
      </div>
    );
  }

  // Citation numbers used in the answer text, e.g. "[2]" -> 2.
  const answerText = message.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join(' ');
  const cited = new Set([...answerText.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));

  return (
    <div className="bubble assistant">
      {message.parts.map((part, i) => {
        if (part.type === 'text') {
          return <p key={i} className="text">{part.text}</p>;
        }
        if (isToolPart(part)) {
          return <ToolCall key={part.toolCallId || i} part={part} />;
        }
        if (part.type === 'data-sources') {
          return <Sources key={i} sources={sourcesOf(part.data)} cited={cited} />;
        }
        return null;
      })}
    </div>
  );
}

function ToolCall({ part }: { part: ToolUIPart | DynamicToolUIPart }) {
  const name = part.type === 'dynamic-tool' ? part.toolName : part.type.slice('tool-'.length);
  const done = part.state === 'output-available';
  const failed = part.state === 'output-error';
  return (
    <details className="tool">
      <summary>
        <span className="tool-name">{name}</span>{' '}
        <span className="meta">{failed ? 'failed' : done ? 'done' : 'running…'}</span>
      </summary>
      <div className="tool-body">
        <div className="meta">Input</div>
        <pre>{JSON.stringify(part.input ?? {}, null, 2)}</pre>
        {done && (
          <>
            <div className="meta">Output</div>
            <pre>{JSON.stringify(part.output, null, 2)}</pre>
          </>
        )}
        {failed && <pre className="error-text">{part.errorText}</pre>}
      </div>
    </details>
  );
}

interface SourcesProps {
  sources: Source[];
  cited: Set<number>;
}

// Sources keep their citation numbers ([1] is the first source). Cited ones come first, labeled
// with their number; the other retrieved posts are listed below, muted.
function Sources({ sources, cited }: SourcesProps) {
  if (sources.length === 0) return null;
  const numbered = sources.map((s, i) => ({ ...s, n: i + 1 }));
  const used = numbered.filter((s) => cited.has(s.n));
  const other = numbered.filter((s) => !cited.has(s.n));
  const link = (s: Source) => (
    <>
      <Link to={`/posts/${s.postId}`}>{s.title}</Link> <span className="meta">by {s.author}</span>
    </>
  );
  return (
    <div className="sources border-line/70 mt-1 border-t pt-2 text-sm">
      {used.length > 0 && (
        <>
          <div className="meta mb-1">Sources</div>
          <ul className="cited m-0 list-none space-y-1 p-0">
            {used.map((s) => (
              <li key={s.postId}>
                <span className="cite-n">[{s.n}]</span> {link(s)}
              </li>
            ))}
          </ul>
        </>
      )}
      {other.length > 0 && (
        <details className="retrieved mt-2">
          <summary className="meta cursor-pointer">
            {used.length > 0 ? 'Also retrieved' : 'Retrieved'} ({other.length})
          </summary>
          <ul className="m-0 mt-1 list-none space-y-1 p-0 opacity-75">
            {other.map((s) => (
              <li key={s.postId}>
                <span className="cite-n">[{s.n}]</span> {link(s)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

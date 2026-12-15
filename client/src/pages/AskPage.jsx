import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ErrorBox } from '../components/Status.jsx';
import { deleteThread, getThread, listThreads } from '../api.js';

// Throws with the server's { message } on HTTP errors (e.g. 503 when no API key is set).
async function checkedFetch(input, init) {
  const res = await fetch(input, init);
  if (!res.ok) {
    const body = await res.clone().json().catch(() => null);
    throw new Error(body?.message || `Request failed (${res.status})`);
  }
  return res;
}

// /ask is a new chat, /ask/:threadId a saved one. A new chat gets its id up front; after its first
// answer is saved the URL switches to /ask/:id without remounting, so the chat survives a reload.
export default function AskPage() {
  const { threadId: routeId } = useParams();
  const navigate = useNavigate();
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const threadId = routeId ?? draftId;

  const [threads, setThreads] = useState([]);
  const [listError, setListError] = useState(null);
  const refresh = useCallback(() => {
    listThreads().then(
      (list) => {
        setThreads(list);
        setListError(null);
      },
      (err) => setListError(err),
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
    (id) => {
      if (!routeId) {
        navigate(`/ask/${id}`, { replace: true });
        setDraftId(crypto.randomUUID()); // the next "/ask" visit starts fresh
      }
      refresh();
    },
    [routeId, navigate, refresh],
  );

  async function remove(id) {
    if (!window.confirm('Delete this chat? The agent will also forget it.')) return;
    try {
      await deleteThread(id);
    } catch (err) {
      if (err.status !== 404) {
        setListError(err);
        return;
      }
    }
    if (id === threadId) newChat();
    refresh();
  }

  return (
    <section className="ask with-sidebar">
      <aside className="threads">
        <button type="button" className="button" onClick={newChat}>
          New chat
        </button>
        <ThreadList threads={threads} activeId={threadId} onDelete={remove} />
        <ErrorBox error={listError} />
      </aside>
      <div className="ask-main">
        <h1>Ask the blog</h1>
        <ChatLoader key={threadId} threadId={threadId} isSaved={Boolean(routeId)} onTurnSaved={onTurnSaved} />
      </div>
    </section>
  );
}

function ThreadList({ threads, activeId, onDelete }) {
  if (threads.length === 0) return <p className="meta">No saved chats yet.</p>;
  return (
    <ul className="thread-list">
      {threads.map((t) => (
        <li key={t.threadId} className={t.threadId === activeId ? 'active' : ''}>
          <Link to={`/ask/${t.threadId}`} title={t.title}>
            <span className="thread-title">{t.title}</span>
            <span className="meta">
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

// Loads a saved chat once (the component is keyed on threadId), then hands it to useChat.
function ChatLoader({ threadId, isSaved, onTurnSaved }) {
  const [initial, setInitial] = useState(isSaved ? null : []);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isSaved) return undefined;
    let alive = true;
    getThread(threadId).then(
      (thread) => alive && setInitial(thread.messages),
      (err) => {
        if (!alive) return;
        if (err.status === 404) setInitial([]); // unknown id: start it as a new chat
        else setError(err);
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

function ChatSession({ threadId, initialMessages, onTurnSaved }) {
  const [input, setInput] = useState('');
  const [steps, setSteps] = useState([]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/ai/chat',
        body: { threadId },
        fetch: checkedFetch,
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
      if (part.type === 'data-step') {
        setSteps((list) => [...list, part.data]);
      }
    },
  });

  const busy = status === 'submitted' || status === 'streaming';

  function onSubmit(e) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setSteps([]);
    sendMessage({ text });
    setInput('');
  }

  return (
    <>
      <div className="chat">
        {messages.length === 0 && (
          <p className="empty">Ask a question about the blog. The answer cites the posts it came from.</p>
        )}
        {messages.map((m) => (
          <Message key={m.id} message={m} />
        ))}
        {busy && <StepList steps={steps} />}
        {status === 'submitted' && <p className="status">Thinking…</p>}
      </div>

      <ErrorBox error={error} />

      <form className="chat-input" onSubmit={onSubmit}>
        <textarea
          rows={2}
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
        {busy ? (
          <button type="button" className="button secondary" onClick={stop}>Stop</button>
        ) : (
          <button type="submit" className="button" disabled={!input.trim()}>Send</button>
        )}
      </form>
    </>
  );
}

const STEP_LABELS = {
  rewrite: 'Rewriting the question',
  retrieve: 'Searching posts',
  grade: 'Checking relevance',
  answer: 'Writing the answer',
  not_found: 'No relevant posts found',
};

function StepList({ steps }) {
  if (steps.length === 0) return null;
  // Keep the latest status per node, in first-seen order.
  const byNode = new Map();
  steps.forEach((s) => byNode.set(s.node, s));
  return (
    <ul className="steps">
      {[...byNode.values()].map((s) => (
        <li key={s.node} className={s.status}>
          {s.status === 'running' ? '…' : '✓'} {STEP_LABELS[s.node] || s.node}
        </li>
      ))}
    </ul>
  );
}

function Message({ message }) {
  if (message.role === 'user') {
    return (
      <div className="bubble user">
        {message.parts.map((p, i) => (p.type === 'text' ? <p key={i}>{p.text}</p> : null))}
      </div>
    );
  }

  // Citation numbers used in the answer text, e.g. "[2]" -> 2.
  const answerText = message.parts.filter((p) => p.type === 'text').map((p) => p.text).join(' ');
  const cited = new Set([...answerText.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));

  return (
    <div className="bubble assistant">
      {message.parts.map((part, i) => {
        if (part.type === 'text') {
          return <p key={i} className="text">{part.text}</p>;
        }
        if (part.type === 'dynamic-tool' || part.type.startsWith('tool-')) {
          return <ToolCall key={part.toolCallId || i} part={part} />;
        }
        if (part.type === 'data-sources') {
          return <Sources key={i} sources={part.data?.sources ?? []} cited={cited} />;
        }
        return null;
      })}
    </div>
  );
}

function ToolCall({ part }) {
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

// Sources keep their citation numbers ([1] is the first source). Cited ones come first, labeled
// with their number; the other retrieved posts are listed below, muted.
function Sources({ sources, cited }) {
  if (sources.length === 0) return null;
  const numbered = sources.map((s, i) => ({ ...s, n: i + 1 }));
  const used = numbered.filter((s) => cited.has(s.n));
  const other = numbered.filter((s) => !cited.has(s.n));
  const link = (s) => (
    <>
      <Link to={`/posts/${s.postId}`}>{s.title}</Link> <span className="meta">by {s.author}</span>
    </>
  );
  return (
    <div className="sources">
      {used.length > 0 && (
        <>
          <div className="meta">Sources</div>
          <ul className="cited">
            {used.map((s) => (
              <li key={s.postId}>
                <span className="cite-n">[{s.n}]</span> {link(s)}
              </li>
            ))}
          </ul>
        </>
      )}
      {other.length > 0 && (
        <details className="retrieved">
          <summary className="meta">
            {used.length > 0 ? 'Also retrieved' : 'Retrieved'} ({other.length})
          </summary>
          <ul>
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

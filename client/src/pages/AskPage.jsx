import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ErrorBox } from '../components/Status.jsx';

// Throws with the server's { message } on HTTP errors (e.g. 503 when no API key is set).
async function checkedFetch(input, init) {
  const res = await fetch(input, init);
  if (!res.ok) {
    const body = await res.clone().json().catch(() => null);
    throw new Error(body?.message || `Request failed (${res.status})`);
  }
  return res;
}

export default function AskPage() {
  // A new threadId starts a new conversation; ChatSession is keyed on it so useChat resets.
  const [threadId, setThreadId] = useState(() => crypto.randomUUID());
  return (
    <section className="ask">
      <div className="page-head">
        <h1>Ask the blog</h1>
        <button type="button" className="button secondary" onClick={() => setThreadId(crypto.randomUUID())}>
          New chat
        </button>
      </div>
      <ChatSession key={threadId} threadId={threadId} />
    </section>
  );
}

function ChatSession({ threadId }) {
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
    transport,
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
          return <Sources key={i} sources={part.data?.sources ?? []} />;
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

function Sources({ sources }) {
  if (sources.length === 0) return null;
  // Deduplicate by post; the order is the citation order ([1] is the first one).
  const unique = sources.filter((s, i) => sources.findIndex((x) => x.postId === s.postId) === i);
  return (
    <div className="sources">
      <div className="meta">Sources</div>
      <ol>
        {unique.map((s) => (
          <li key={s.postId}>
            <Link to={`/posts/${s.postId}`}>{s.title}</Link> <span className="meta">by {s.author}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

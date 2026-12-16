import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { deletePost, getPost, imageUrl, suggestTags, summarizePost, toError, updatePost } from '../api';
import { ErrorBox, Loading } from '../components/Status';
import TagList from '../components/TagList';
import { useAuth } from '../auth/useAuth';
import { canEditPost } from '../auth/permissions';
import { MAX_TAGS, normalizeTag, tagProblem } from '../tags';
import type { Post, SummaryResponse, TagsResponse } from '../types';

interface AiState<T> {
  loading: boolean;
  result: T | null;
  error: Error | null;
}

// One AI action (summary or tags) with its own loading / result / error state.
function useAiAction<T>(action: (id: string) => Promise<T>, id: string): [AiState<T>, () => Promise<void>] {
  const [state, setState] = useState<AiState<T>>({ loading: false, result: null, error: null });
  const run = async () => {
    setState({ loading: true, result: null, error: null });
    try {
      setState({ loading: false, result: await action(id), error: null });
    } catch (err) {
      setState({ loading: false, result: null, error: toError(err) });
    }
  };
  return [state, run];
}

export default function PostPage() {
  // The route always has an :id; the fallback only keeps the type honest.
  const id = useParams().id ?? '';
  const navigate = useNavigate();
  const { user } = useAuth();
  const [post, setPost] = useState<Post | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [summary, runSummary] = useAiAction<SummaryResponse>(summarizePost, id);
  const [tags, runTags] = useAiAction<TagsResponse>(suggestTags, id);
  const [savingTags, setSavingTags] = useState(false);
  const [saveTagsError, setSaveTagsError] = useState<Error | null>(null);

  useEffect(() => {
    let cancelled = false;
    setPost(null);
    setError(null);
    getPost(id)
      .then((p) => !cancelled && setPost(p))
      .catch((err: unknown) => !cancelled && setError(toError(err)));
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Adds the suggested tags to the post's own (no model call: the suggestion is already here).
  // Suggestions the API would reject ("Node.js", "c++") are skipped, so one bad tag does not
  // fail the save.
  async function saveSuggestedTags(suggestedByModel: string[]) {
    const suggested = suggestedByModel.map(normalizeTag).filter((t) => t && !tagProblem([t]));
    const merged = [...new Set([...(post?.tags ?? []), ...suggested])].slice(0, MAX_TAGS);
    setSavingTags(true);
    setSaveTagsError(null);
    try {
      setPost(await updatePost(id, { tags: merged }));
    } catch (err) {
      setSaveTagsError(toError(err));
    } finally {
      setSavingTags(false);
    }
  }

  async function handleDelete() {
    if (!post) return;
    if (!window.confirm(`Delete "${post.title}"?`)) return;
    setDeleting(true);
    try {
      await deletePost(id);
      navigate('/');
    } catch (err) {
      setError(toError(err));
      setDeleting(false);
    }
  }

  if (error && !post) {
    return (
      <section>
        <ErrorBox error={error} />
        <Link to="/">Back to posts</Link>
      </section>
    );
  }
  if (!post) return <Loading>Loading post…</Loading>;

  const mayEdit = canEditPost(user, post);

  return (
    <article className="post-page">
      <p><Link to="/">← All posts</Link></p>
      <h1>{post.title}</h1>
      <p className="meta">by {post.author}</p>
      <TagList tags={post.tags} />
      {post.picture && <img className="hero" src={imageUrl(post.picture) ?? undefined} alt="" />}
      <div className="content">{post.content}</div>

      {mayEdit && (
        <div className="row">
          <Link className="button secondary" to={`/posts/${id}/edit`}>Edit</Link>
          <button type="button" className="link-danger" disabled={deleting} onClick={handleDelete}>
            {deleting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      )}

      <section className="ai-panel">
        <h2>AI actions</h2>
        {!user && (
          <p className="meta">
            <Link to="/login" state={{ from: `/posts/${id}` }}>Log in</Link> to summarize this post or suggest tags.
          </p>
        )}
        {user && (
          <div className="row">
            <button type="button" className="button secondary" disabled={summary.loading} onClick={runSummary}>
              {summary.loading ? 'Summarizing…' : 'Summarize'}
            </button>
            <button type="button" className="button secondary" disabled={tags.loading} onClick={runTags}>
              {tags.loading ? 'Suggesting…' : 'Suggest tags'}
            </button>
          </div>
        )}

        {summary.error && <ErrorBox error={summary.error} />}
        {summary.result && <p className="summary">{summary.result.summary}</p>}

        {tags.error && <ErrorBox error={tags.error} />}
        {tags.result && (
          <div>
            <p className="meta">Suggested tags:</p>
            <ul className="tags">
              {tags.result.tags.map((t) => <li key={t} className="tag">#{t}</li>)}
            </ul>
            {mayEdit && (
              <button
                type="button"
                className="button secondary small"
                disabled={savingTags}
                onClick={() => {
                  if (tags.result) void saveSuggestedTags(tags.result.tags);
                }}
              >
                {savingTags ? 'Saving…' : 'Add to post'}
              </button>
            )}
            {saveTagsError && <ErrorBox error={saveTagsError} />}
          </div>
        )}
      </section>
    </article>
  );
}

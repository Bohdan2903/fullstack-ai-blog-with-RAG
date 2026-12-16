import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { deletePost, imageUrl, listPosts, listTags, toError } from '../api';
import { ErrorBox, Loading } from '../components/Status';
import { useAuth } from '../auth/useAuth';
import { canEditPost } from '../auth/permissions';
import ExpandableText from '../components/ExpandableText';
import TagList from '../components/TagList';
import Pagination from '../components/Pagination';
import type { Post, PostsPage, TagCount } from '../types';

// ?page= from the URL; anything that is not a positive whole number means page 1.
function pageFrom(searchParams: URLSearchParams): number {
  const n = Number(searchParams.get('page'));
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

export default function PostsList() {
  const [result, setResult] = useState<PostsPage | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [allTags, setAllTags] = useState<TagCount[]>([]);
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const tag = searchParams.get('tag') || '';
  const page = pageFrom(searchParams);
  const posts = result?.items ?? null;

  const load = useCallback(() => {
    setError(null);
    return listPosts({ tag, page })
      .then(setResult)
      .catch((err: unknown) => setError(toError(err)));
  }, [tag, page]);

  useEffect(() => {
    setResult(null);
    void load();
    window.scrollTo({ top: 0 });
  }, [load]);

  // The tag filter bar. A failure here only hides the bar.
  useEffect(() => {
    listTags().then(setAllTags).catch(() => setAllTags([]));
  }, []);

  async function handleDelete(post: Post) {
    if (!window.confirm(`Delete "${post.title}"?`)) return;
    setDeletingId(post._id);
    setError(null);
    try {
      await deletePost(post._id);
      // Reload the page, so a post from the next page moves up and the counts stay right.
      await load();
    } catch (err) {
      setError(toError(err));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section>
      <div className="page-head">
        <h1>Posts</h1>
        {user && <Link className="button" to="/posts/new">New post</Link>}
      </div>

      {allTags.length > 0 && (
        <nav className="tag-filter" aria-label="Filter by tag">
          <Link to="/" className={tag ? 'tag' : 'tag active'} aria-current={tag ? undefined : 'true'}>All</Link>
          {allTags.map(({ tag: t, count }) => (
            <Link
              key={t}
              to={`/?tag=${encodeURIComponent(t)}`}
              className={t === tag ? 'tag active' : 'tag'}
              aria-current={t === tag ? 'true' : undefined}
            >
              #{t} <span className="count">{count}</span>
            </Link>
          ))}
        </nav>
      )}
      {tag && (
        <p className="meta">
          Posts tagged <strong>#{tag}</strong> · <Link to="/">show all</Link>
        </p>
      )}
      {result && result.total > 0 && (
        <p className="meta">
          {result.total} {result.total === 1 ? 'post' : 'posts'}
          {result.pages > 1 && ` · page ${Math.min(page, result.pages)} of ${result.pages}`}
        </p>
      )}

      <ErrorBox error={error} />
      {posts === null && !error && <Loading />}
      {result && posts?.length === 0 && result.total > 0 && (
        <p className="empty">There is no page {page}. <Link to={tag ? `/?tag=${encodeURIComponent(tag)}` : '/'}>Go to the first page.</Link></p>
      )}
      {result && posts?.length === 0 && result.total === 0 && !tag && (
        <p className="empty">
          No posts yet.{' '}
          {user ? <Link to="/posts/new">Write the first one.</Link> : <Link to="/login" state={{ from: '/posts/new' }}>Log in to write one.</Link>}
        </p>
      )}
      {result && posts?.length === 0 && result.total === 0 && tag && <p className="empty">No posts with this tag.</p>}

      {posts && posts.length > 0 && (
        <ul className="post-list">
          {posts.map((post) => (
            <li key={post._id} className="post-card">
              {post.picture && <img src={imageUrl(post.picture) ?? undefined} alt="" className="thumb" />}
              <div className="post-card-body">
                <Link to={`/posts/${post._id}`} className="post-title">{post.title}</Link>
                <p className="meta">by {post.author}</p>
                <TagList tags={post.tags} active={tag} />
                <ExpandableText text={post.content} className="excerpt" />
                {canEditPost(user, post) && (
                  <div className="row">
                    <Link to={`/posts/${post._id}/edit`}>Edit</Link>
                    <button
                      type="button"
                      className="link-danger"
                      disabled={deletingId === post._id}
                      onClick={() => handleDelete(post)}
                    >
                      {deletingId === post._id ? 'Deleting…' : 'Delete'}
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {result && <Pagination page={result.page} pages={result.pages} />}
    </section>
  );
}

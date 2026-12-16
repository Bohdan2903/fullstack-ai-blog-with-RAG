import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { deletePost, imageUrl, listPosts, listTags } from '../api.js';
import { ErrorBox, Loading } from '../components/Status.jsx';
import ExpandableText from '../components/ExpandableText.jsx';
import TagList from '../components/TagList.jsx';
import Pagination from '../components/Pagination.jsx';

// ?page= from the URL; anything that is not a positive whole number means page 1.
function pageFrom(searchParams) {
  const n = Number(searchParams.get('page'));
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

export default function PostsList() {
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [allTags, setAllTags] = useState([]);
  const [searchParams] = useSearchParams();
  const tag = searchParams.get('tag') || '';
  const page = pageFrom(searchParams);
  const posts = result?.items ?? null;

  const load = useCallback(() => {
    setError(null);
    return listPosts({ tag, page })
      .then(setResult)
      .catch((err) => setError(err));
  }, [tag, page]);

  useEffect(() => {
    setResult(null);
    load();
    window.scrollTo({ top: 0 });
  }, [load]);

  // The tag filter bar. A failure here only hides the bar.
  useEffect(() => {
    listTags().then(setAllTags).catch(() => setAllTags([]));
  }, []);

  async function handleDelete(post) {
    if (!window.confirm(`Delete "${post.title}"?`)) return;
    setDeletingId(post._id);
    setError(null);
    try {
      await deletePost(post._id);
      // Reload the page, so a post from the next page moves up and the counts stay right.
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section>
      <div className="page-head">
        <h1>Posts</h1>
        <Link className="button" to="/posts/new">New post</Link>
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
      {result?.total > 0 && (
        <p className="meta">
          {result.total} {result.total === 1 ? 'post' : 'posts'}
          {result.pages > 1 && ` · page ${Math.min(page, result.pages)} of ${result.pages}`}
        </p>
      )}

      <ErrorBox error={error} />
      {posts === null && !error && <Loading />}
      {posts?.length === 0 && result.total > 0 && (
        <p className="empty">There is no page {page}. <Link to={tag ? `/?tag=${encodeURIComponent(tag)}` : '/'}>Go to the first page.</Link></p>
      )}
      {posts?.length === 0 && result.total === 0 && !tag && (
        <p className="empty">No posts yet. <Link to="/posts/new">Write the first one.</Link></p>
      )}
      {posts?.length === 0 && result.total === 0 && tag && <p className="empty">No posts with this tag.</p>}

      {posts?.length > 0 && (
        <ul className="post-list">
          {posts.map((post) => (
            <li key={post._id} className="post-card">
              {post.picture && <img src={imageUrl(post.picture)} alt="" className="thumb" />}
              <div className="post-card-body">
                <Link to={`/posts/${post._id}`} className="post-title">{post.title}</Link>
                <p className="meta">by {post.author}</p>
                <TagList tags={post.tags} active={tag} />
                <ExpandableText text={post.content} className="excerpt" />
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
              </div>
            </li>
          ))}
        </ul>
      )}

      {result && <Pagination page={result.page} pages={result.pages} />}
    </section>
  );
}

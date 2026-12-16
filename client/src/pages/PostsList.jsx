import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { deletePost, imageUrl, listPosts } from '../api.js';
import { ErrorBox, Loading } from '../components/Status.jsx';
import ExpandableText from '../components/ExpandableText.jsx';

export default function PostsList() {
  const [posts, setPosts] = useState(null);
  const [error, setError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const load = useCallback(() => {
    setError(null);
    return listPosts()
      .then(setPosts)
      .catch((err) => setError(err));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleDelete(post) {
    if (!window.confirm(`Delete "${post.title}"?`)) return;
    setDeletingId(post._id);
    setError(null);
    try {
      await deletePost(post._id);
      setPosts((list) => list.filter((p) => p._id !== post._id));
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

      <ErrorBox error={error} />
      {posts === null && !error && <Loading />}
      {posts?.length === 0 && (
        <p className="empty">No posts yet. <Link to="/posts/new">Write the first one.</Link></p>
      )}

      {posts?.length > 0 && (
        <ul className="post-list">
          {posts.map((post) => (
            <li key={post._id} className="post-card">
              {post.picture && <img src={imageUrl(post.picture)} alt="" className="thumb" />}
              <div className="post-card-body">
                <Link to={`/posts/${post._id}`} className="post-title">{post.title}</Link>
                <p className="meta">by {post.author}</p>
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
    </section>
  );
}

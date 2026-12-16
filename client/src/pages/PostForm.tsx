import { useEffect, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { createPost, getPost, imageUrl, toError, updatePost } from '../api';
import { ErrorBox, Loading } from '../components/Status';
import { MAX_TAGS, parseTagInput, tagProblem } from '../tags';

// The form keeps tags as the raw text the user types; they are parsed on submit.
interface FormFields {
  author: string;
  title: string;
  content: string;
  tags: string;
}

const EMPTY: FormFields = { author: '', title: '', content: '', tags: '' };

export default function PostForm() {
  const id = useParams().id;
  const isEdit = Boolean(id);
  const navigate = useNavigate();

  const [fields, setFields] = useState<FormFields>(EMPTY);
  const [currentPicture, setCurrentPicture] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // Load the post when editing.
  useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;
    setLoading(true);
    getPost(id)
      .then((post) => {
        if (cancelled) return;
        setFields({ author: post.author, title: post.title, content: post.content, tags: (post.tags ?? []).join(', ') });
        setCurrentPicture(post.picture || null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(toError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Local preview of the picture chosen in the file input.
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const onChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFields((f) => ({ ...f, [name]: value }));
  };

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const clean = {
      author: fields.author.trim(),
      title: fields.title.trim(),
      content: fields.content.trim(),
      tags: parseTagInput(fields.tags),
    };
    if (!clean.author || !clean.title || !clean.content) {
      setError(new Error('Author, title and content are required.'));
      return;
    }
    const problem = tagProblem(clean.tags);
    if (problem) {
      setError(new Error(problem));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = id ? await updatePost(id, clean, file) : await createPost(clean, file);
      navigate(`/posts/${saved._id}`);
    } catch (err) {
      setError(toError(err));
      setSaving(false);
    }
  }

  if (loading) return <Loading>Loading post…</Loading>;

  const tagPreview = parseTagInput(fields.tags);
  const shownPicture = previewUrl || (currentPicture ? imageUrl(currentPicture) : null);

  return (
    <section>
      <h1>{isEdit ? 'Edit post' : 'New post'}</h1>
      <ErrorBox error={error} />

      <form className="form" onSubmit={onSubmit}>
        <label>
          Author
          <input name="author" value={fields.author} onChange={onChange} required />
        </label>
        <label>
          Title
          <input name="title" value={fields.title} onChange={onChange} required />
        </label>
        <label>
          Content
          <textarea name="content" rows={10} value={fields.content} onChange={onChange} required />
        </label>
        <label>
          Tags <span className="meta">(optional, up to {MAX_TAGS}, separated by commas)</span>
          <input name="tags" value={fields.tags} onChange={onChange} placeholder="rag, node-js, cooking" />
          {tagPreview.length > 0 && (
            <ul className="tags" aria-label="Tags to save">
              {tagPreview.map((t) => <li key={t} className="tag">#{t}</li>)}
            </ul>
          )}
        </label>
        <label>
          Picture {isEdit && currentPicture && !file && <span className="meta">(leave empty to keep the current one)</span>}
          <input
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <span className="meta">PNG, JPEG, GIF, WebP or AVIF, up to 5 MB</span>
        </label>
        {shownPicture && <img className="preview" src={shownPicture} alt="" />}

        <div className="row">
          <button type="submit" className="button" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create post'}
          </button>
          <Link to={isEdit ? `/posts/${id}` : '/'}>Cancel</Link>
        </div>
      </form>
    </section>
  );
}

import { useEffect, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { createPost, getPost, imageUrl, toError, updatePost } from '../api';
import { ErrorBox, Loading } from '../components/Status';
import { useAuth } from '../auth/useAuth';
import { canEditPost, isLimitedUser } from '../auth/permissions';
import { MAX_TAGS, parseTagInput, tagProblem } from '../tags';
import type { Post } from '../types';

// The form keeps tags as the raw text the user types; they are parsed on submit.
// The author is not a field: the server sets it from the logged-in user.
interface FormFields {
  title: string;
  content: string;
  tags: string;
}

const EMPTY: FormFields = { title: '', content: '', tags: '' };

export default function PostForm() {
  const id = useParams().id;
  const isEdit = Boolean(id);
  const navigate = useNavigate();
  const { user } = useAuth();

  const [fields, setFields] = useState<FormFields>(EMPTY);
  const [currentPicture, setCurrentPicture] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(isEdit);
  const [denied, setDenied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // Load the post when editing. A post the user may not edit is not shown in the form.
  useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;
    setLoading(true);
    getPost(id)
      .then((post: Post) => {
        if (cancelled) return;
        if (!canEditPost(user, post)) {
          setDenied(true);
          return;
        }
        setFields({ title: post.title, content: post.content, tags: (post.tags ?? []).join(', ') });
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
    // user is read once per post load; the route guard already ensures someone is logged in.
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
      title: fields.title.trim(),
      content: fields.content.trim(),
      tags: parseTagInput(fields.tags),
    };
    if (!clean.title || !clean.content) {
      setError(new Error('Title and content are required.'));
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
  if (denied) {
    return (
      <section className="narrow text-center">
        <h1>Edit post</h1>
        <p className="notice mt-4">You can edit only your own posts.</p>
        <p className="mt-4"><Link to={`/posts/${id}`}>Back to the post</Link></p>
      </section>
    );
  }

  const tagPreview = parseTagInput(fields.tags);
  const shownPicture = previewUrl || (currentPicture ? imageUrl(currentPicture) : null);

  return (
    <section>
      <h1>{isEdit ? 'Edit post' : 'New post'}</h1>
      <p className="meta mt-1">
        {isEdit ? 'Changes are published as soon as you save.' : 'Published straight away, and indexed for the AI chat a moment later.'}
      </p>
      <ErrorBox error={error} />

      <form className="form mt-6" onSubmit={onSubmit}>
        <label className="grid gap-1.5">
          Title
          <input name="title" value={fields.title} onChange={onChange} required />
        </label>
        <label className="grid gap-1.5">
          Content
          <textarea name="content" rows={14} value={fields.content} onChange={onChange} required />
        </label>
        <label className="grid gap-1.5">
          <span>
            Tags <span className="meta font-normal">(optional, up to {MAX_TAGS}, separated by commas)</span>
          </span>
          <input name="tags" value={fields.tags} onChange={onChange} placeholder="rag, node-js, cooking" />
          {tagPreview.length > 0 && (
            <ul className="tags mt-1" aria-label="Tags to save">
              {tagPreview.map((t) => <li key={t} className="tag">#{t}</li>)}
            </ul>
          )}
        </label>
        {isLimitedUser(user) ? (
          <p className="notice">Pictures can be added once your email is confirmed.</p>
        ) : (
          <label className="grid gap-1.5">
            <span>
              Picture{' '}
              {isEdit && currentPicture && !file && (
                <span className="meta font-normal">(leave empty to keep the current one)</span>
              )}
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
              className="file:bg-sunken file:text-ink-soft text-muted cursor-pointer text-sm file:mr-3
                file:cursor-pointer file:rounded-md file:border-0 file:px-3 file:py-1.5 file:text-sm"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <span className="meta">PNG, JPEG, GIF, WebP or AVIF, up to 5 MB</span>
          </label>
        )}
        {shownPicture && (
          <img className="border-line max-h-80 w-full rounded-xl border object-cover" src={shownPicture} alt="" />
        )}

        <div className="border-line flex items-center gap-4 border-t pt-5">
          <button type="submit" className="button" disabled={saving}>
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create post'}
          </button>
          <Link to={isEdit ? `/posts/${id}` : '/'} className="text-muted text-sm no-underline hover:underline">
            Cancel
          </Link>
        </div>
      </form>
    </section>
  );
}

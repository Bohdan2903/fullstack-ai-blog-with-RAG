// Thin client for the REST API. All paths are relative, the Vite dev server proxies them to the backend.
const BASE = '/api';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request(path, { method = 'GET', json, form } = {}) {
  const init = { method, headers: {} };
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  }
  if (form) init.body = form;

  let res;
  try {
    res = await fetch(BASE + path, init);
  } catch {
    throw new ApiError('Cannot reach the server. Is the backend running?', 0);
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 503) {
      throw new ApiError(data?.message || 'AI features are not configured', 503);
    }
    throw new ApiError(data?.message || `Request failed (${res.status})`, res.status);
  }
  return data;
}

// Post fields are sent as multipart when a picture is attached, JSON otherwise. In multipart a
// list (tags) goes as a comma-separated string, which the API accepts too.
function postBody(fields, picture, extra = {}) {
  if (picture) {
    const form = new FormData();
    Object.entries({ ...extra, ...fields }).forEach(([k, v]) =>
      form.append(k, Array.isArray(v) ? v.join(',') : (v ?? '')),
    );
    form.append('picture', picture);
    return { form };
  }
  return { json: { ...extra, ...fields } };
}

export const imageUrl = (picture) => (picture ? `/${picture}` : null);

// One page: { items, total, page, limit, pages }.
export const listPosts = ({ tag, page, limit } = {}) => {
  const params = new URLSearchParams();
  if (tag) params.set('tag', tag);
  if (page > 1) params.set('page', String(page));
  if (limit) params.set('limit', String(limit));
  const qs = params.toString();
  return request(`/posts${qs ? `?${qs}` : ''}`);
};
export const listTags = () => request('/posts/tags');
export const getPost = (id) => request(`/posts/${id}`);
export const deletePost = (id) => request(`/posts/${id}`, { method: 'DELETE' });

export const createPost = (fields, picture) =>
  request('/posts', { method: 'POST', ...postBody(fields, picture) });

export const updatePost = (id, fields, picture) =>
  request('/posts', { method: 'PUT', ...postBody(fields, picture, { _id: id }) });

export const summarizePost = (id) => request(`/ai/posts/${id}/summary`, { method: 'POST' });
export const suggestTags = (id) => request(`/ai/posts/${id}/tags`, { method: 'POST' });

// Saved chats (no API key needed).
export const listThreads = () => request('/ai/threads');
export const getThread = (id) => request(`/ai/threads/${encodeURIComponent(id)}`);
export const deleteThread = (id) => request(`/ai/threads/${encodeURIComponent(id)}`, { method: 'DELETE' });

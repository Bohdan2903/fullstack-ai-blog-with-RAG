// Thin client for the REST API. All paths are relative, the Vite dev server proxies them to the backend.
import { authorizedFetch } from './auth/session';
import type {
  ErrorBody,
  Post,
  PostFields,
  PostsPage,
  SummaryResponse,
  TagCount,
  TagsResponse,
  ThreadDetail,
  ThreadSummary,
  ValidationIssue,
} from './types';

const BASE = '/api';

// Anything caught in a catch block as an Error, for error state and ErrorBox.
export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export class ApiError extends Error {
  status: number;
  // Field problems of a 400 validation response; undefined for every other error.
  errors?: ValidationIssue[];

  constructor(message: string, status: number, errors?: ValidationIssue[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.errors = errors;
  }
}

// The server's { message } if the body has one, otherwise undefined. The body is untrusted JSON.
function messageOf(data: unknown): string | undefined {
  if (typeof data === 'object' && data !== null && 'message' in data) {
    const body = data as Partial<ErrorBody>;
    return typeof body.message === 'string' ? body.message : undefined;
  }
  return undefined;
}

// The `errors` list of a validation body, or undefined. The body is untrusted JSON.
function validationIssuesOf(data: unknown): ValidationIssue[] | undefined {
  if (typeof data !== 'object' || data === null || !('errors' in data) || !Array.isArray(data.errors)) return undefined;
  const issues = data.errors.filter(
    (e): e is ValidationIssue =>
      typeof e === 'object' && e !== null && typeof e.field === 'string' && typeof e.message === 'string',
  );
  return issues.length > 0 ? issues : undefined;
}

interface RequestOptions {
  method?: string;
  json?: unknown;
  form?: FormData;
  // false for login, register and logout: no Bearer token, no refresh on 401.
  auth?: boolean;
}

// The caller states the response type; the API is trusted to match docs/ai/API_CONTRACT.md.
// Exported for the auth endpoints (src/auth/authApi.ts).
export async function request<T>(
  path: string,
  { method = 'GET', json, form, auth = true }: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  const init: RequestInit = { method, headers };
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  }
  if (form) init.body = form;

  let res: Response;
  try {
    res = await authorizedFetch(BASE + path, init, { auth });
  } catch {
    throw new ApiError('Cannot reach the server. Is the backend running?', 0);
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 503) {
      throw new ApiError(messageOf(data) || 'AI features are not configured', 503);
    }
    const errors = res.status === 400 ? validationIssuesOf(data) : undefined;
    throw new ApiError(messageOf(data) || `Request failed (${res.status})`, res.status, errors);
  }
  return data as T;
}

// Post fields are sent as multipart when a picture is attached, JSON otherwise. In multipart a
// list (tags) goes as a comma-separated string, which the API accepts too.
type PostBody = { form: FormData } | { json: Record<string, unknown> };

function postBody(fields: Partial<PostFields>, picture: File | null, extra: Record<string, unknown> = {}): PostBody {
  if (picture) {
    const form = new FormData();
    Object.entries({ ...extra, ...fields }).forEach(([k, v]) =>
      form.append(k, Array.isArray(v) ? v.join(',') : String(v ?? '')),
    );
    form.append('picture', picture);
    return { form };
  }
  return { json: { ...extra, ...fields } };
}

export const imageUrl = (picture: string | null | undefined): string | null => (picture ? `/${picture}` : null);

export interface ListPostsParams {
  tag?: string;
  page?: number;
  limit?: number;
}

// One page: { items, total, page, limit, pages }.
export const listPosts = ({ tag, page, limit }: ListPostsParams = {}): Promise<PostsPage> => {
  const params = new URLSearchParams();
  if (tag) params.set('tag', tag);
  if (page && page > 1) params.set('page', String(page));
  if (limit) params.set('limit', String(limit));
  const qs = params.toString();
  return request<PostsPage>(`/posts${qs ? `?${qs}` : ''}`);
};
export const listTags = (): Promise<TagCount[]> => request<TagCount[]>('/posts/tags');
export const getPost = (id: string): Promise<Post> => request<Post>(`/posts/${id}`);
export const deletePost = (id: string): Promise<Post> => request<Post>(`/posts/${id}`, { method: 'DELETE' });

export const createPost = (fields: Partial<PostFields>, picture: File | null): Promise<Post> =>
  request<Post>('/posts', { method: 'POST', ...postBody(fields, picture) });

export const updatePost = (id: string, fields: Partial<PostFields>, picture: File | null = null): Promise<Post> =>
  request<Post>('/posts', { method: 'PUT', ...postBody(fields, picture, { _id: id }) });

export const summarizePost = (id: string): Promise<SummaryResponse> =>
  request<SummaryResponse>(`/ai/posts/${id}/summary`, { method: 'POST' });
export const suggestTags = (id: string): Promise<TagsResponse> =>
  request<TagsResponse>(`/ai/posts/${id}/tags`, { method: 'POST' });

// Saved chats (no API key needed).
export const listThreads = (): Promise<ThreadSummary[]> => request<ThreadSummary[]>('/ai/threads');
export const getThread = (id: string): Promise<ThreadDetail> =>
  request<ThreadDetail>(`/ai/threads/${encodeURIComponent(id)}`);
export const deleteThread = (id: string): Promise<void> =>
  request<void>(`/ai/threads/${encodeURIComponent(id)}`, { method: 'DELETE' });

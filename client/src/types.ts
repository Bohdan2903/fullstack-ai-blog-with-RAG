// Response shapes of the REST API, from docs/ai/API_CONTRACT.md. Keep in sync with the backend.
import type { UIMessage } from 'ai';

// Post = { _id, author, title, content, tags, picture?, __v }. `picture` is a file name served at /<picture>.
export interface Post {
  _id: string;
  author: string;
  title: string;
  content: string;
  tags: string[];
  picture?: string;
  __v: number;
}

// The fields the forms send (tags as a list; the API also accepts a comma-separated string).
export interface PostFields {
  author: string;
  title: string;
  content: string;
  tags: string[];
}

// GET /api/posts: one page, newest first.
export interface PostsPage {
  items: Post[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

// GET /api/posts/tags: the most used tags.
export interface TagCount {
  tag: string;
  count: number;
}

// Citation source of an answer, also used in data-sources parts.
export interface Source {
  postId: string;
  title: string;
  author: string;
}

// GET /api/ai/search
export interface SearchHit extends Source {
  score: number;
  snippet: string;
}

export interface SearchResponse {
  query: string;
  hits: SearchHit[];
}

// POST /api/ai/ask (non-streaming)
export interface AskResponse {
  answer: string;
  sources: Source[];
}

// POST /api/ai/posts/:id/summary
export interface SummaryResponse {
  summary: string;
}

// POST /api/ai/posts/:id/tags (suggested, not saved)
export interface TagsResponse {
  tags: string[];
}

// GET /api/ai/threads: one item per saved chat, newest first.
export interface ThreadSummary {
  threadId: string;
  title: string;
  updatedAt: string;
  turnCount: number;
}

// GET /api/ai/threads/:id: the chat as AI SDK UI messages.
export interface ThreadDetail {
  threadId: string;
  title: string;
  updatedAt: string;
  messages: UIMessage[];
}

// Error body of every non-2xx response: { "message": "..." }.
export interface ErrorBody {
  message: string;
}

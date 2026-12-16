import { DynamicStructuredTool } from '@langchain/core/tools';
import { z } from 'zod';
import { getConfig } from '../config.ts';
import type { PostsRepo, Retriever, Source } from '../types.ts';

export const MAX_TOOL_CHARS_PER_POST = 2000;

const truncate = (text = ''): string =>
  text.length > MAX_TOOL_CHARS_PER_POST ? `${text.slice(0, MAX_TOOL_CHARS_PER_POST)}…` : text;

const toSource = (p: { postId?: string; _id?: string; title: string; author: string }): Source => ({
  postId: String(p.postId ?? p._id),
  title: p.title,
  author: p.author,
});

// What graph.ts reads from a tool result (the ToolMessage artifact).
export interface ToolArtifact {
  sources: Source[];
}
type ToolResult = [string, ToolArtifact];

// Each tool returns [content, artifact]. The artifact lists the posts the tool actually read;
// graph.js merges them into `sources` and numbers them for citation.
export function createTools({ posts, retriever }: { posts: PostsRepo; retriever: Retriever }) {
  const searchPosts = new DynamicStructuredTool({
    name: 'search_posts',
    description: 'Semantic search over the blog. Returns matching posts with short excerpts.',
    schema: z.object({
      query: z.string().min(1).max(500),
      limit: z.number().int().min(1).max(10).optional(),
    }),
    responseFormat: 'content_and_artifact',
    func: async ({ query, limit }): Promise<ToolResult> => {
      const hits = await retriever.search(query, { k: limit ?? getConfig().topK });
      if (hits.length === 0) return ['No matching posts.', { sources: [] }];
      const content = hits
        .map((h) => `Post ${h.postId} | ${h.title} by ${h.author}\n${truncate(h.text)}`)
        .join('\n\n');
      return [content, { sources: hits.map(toSource) }];
    },
  });

  const getPost = new DynamicStructuredTool({
    name: 'get_post',
    description: 'Fetch one full post by its id (postId from a source).',
    schema: z.object({ postId: z.string().min(1).max(64) }),
    responseFormat: 'content_and_artifact',
    func: async ({ postId }): Promise<ToolResult> => {
      const post = await posts.getById(postId);
      if (!post) return ['Post not found.', { sources: [] }];
      const content = `Post ${post._id} | ${post.title} by ${post.author}\n${truncate(post.content)}`;
      return [content, { sources: [toSource(post)] }];
    },
  });

  const postsByAuthor = new DynamicStructuredTool({
    name: 'posts_by_author',
    description: 'List the posts written by an author (title and id).',
    schema: z.object({ author: z.string().min(1).max(200) }),
    responseFormat: 'content_and_artifact',
    func: async ({ author }): Promise<ToolResult> => {
      const list = await posts.listByAuthor(author, 10);
      if (list.length === 0) return [`No posts by ${author}.`, { sources: [] }];
      const content = list.map((p) => `Post ${p._id} | ${p.title} by ${p.author}`).join('\n');
      return [content, { sources: list.map(toSource) }];
    },
  });

  const listPosts = new DynamicStructuredTool({
    name: 'list_posts',
    description: 'List the most recent posts (title and author only).',
    schema: z.object({ limit: z.number().int().min(1).max(20).optional() }),
    responseFormat: 'content_and_artifact',
    func: async ({ limit }): Promise<ToolResult> => {
      const list = await posts.latest(limit ?? 10);
      if (list.length === 0) return ['The blog has no posts yet.', { sources: [] }];
      const content = list.map((p) => `Post ${p._id} | ${p.title} by ${p.author}`).join('\n');
      return [content, { sources: list.map(toSource) }];
    },
  });

  return [searchPosts, getPost, postsByAuthor, listPosts];
}

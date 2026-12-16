import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import type { Chunk, PostLike } from '../types.ts';

// Splits one post into chunk records. The title is prepended to the text that gets embedded
// (not stored in `text`), so short posts still match on their topic.
export async function chunkPost(post: PostLike, { chunkSize = 800, chunkOverlap = 100 } = {}): Promise<Chunk[]> {
  const splitter = new RecursiveCharacterTextSplitter({ chunkSize, chunkOverlap });
  const pieces = await splitter.splitText(String(post.content ?? ''));
  const postId = String(post._id);
  return pieces.map((text, chunkIndex) => ({
    postId,
    title: String(post.title ?? ''),
    author: String(post.author ?? ''),
    authorId: post.authorId ? String(post.authorId) : null,
    chunkIndex,
    text,
  }));
}

export function embeddingInput(chunk: Pick<Chunk, 'title' | 'text'>): string {
  return `${chunk.title}\n${chunk.text}`;
}

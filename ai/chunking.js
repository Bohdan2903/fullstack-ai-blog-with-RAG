import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';

// Splits one post into chunk records. The title is prepended to the text that gets embedded
// (not stored in `text`), so short posts still match on their topic.
export async function chunkPost(post, { chunkSize = 800, chunkOverlap = 100 } = {}) {
  const splitter = new RecursiveCharacterTextSplitter({ chunkSize, chunkOverlap });
  const pieces = await splitter.splitText(String(post.content ?? ''));
  const postId = String(post._id);
  return pieces.map((text, chunkIndex) => ({
    postId,
    title: String(post.title ?? ''),
    author: String(post.author ?? ''),
    chunkIndex,
    text,
  }));
}

export function embeddingInput(chunk) {
  return `${chunk.title}\n${chunk.text}`;
}

// Same rules as the API (src/modules/posts/tags.ts), so the form can show problems before saving.
export const MAX_TAGS = 5;
const TAG = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

export const normalizeTag = (raw: string): string =>
  raw.trim().replace(/^#+/, '').trim().toLowerCase().replace(/\s+/g, '-');

// "rag, Node JS, #ai" -> ['rag', 'node-js', 'ai']
export function parseTagInput(text: string): string[] {
  const tags: string[] = [];
  for (const part of text.split(',')) {
    const tag = normalizeTag(part);
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

// A message for the first problem, or null.
export function tagProblem(tags: string[]): string | null {
  if (tags.length > MAX_TAGS) return `Use at most ${MAX_TAGS} tags.`;
  const bad = tags.find((t) => t.length > 30 || !TAG.test(t));
  return bad ? `"${bad}" is not a valid tag: use letters, digits and dashes, up to 30 characters.` : null;
}

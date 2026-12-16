import HttpError from '../../shared/http/HttpError.ts';

export const MAX_TAGS = 5;
export const MAX_TAG_LENGTH = 30;

// Letters (any language), digits and inner dashes: "rag", "node-js", "выпечка".
const TAG = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

// One tag as stored and matched: trimmed, lower case, no leading "#", spaces become dashes.
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').trim().toLowerCase().replace(/\s+/g, '-');
}

// Tags from a request body: a JSON array, or a comma-separated string (multipart forms send
// strings). Empty entries and duplicates are dropped; an empty value clears the tags.
export function parseTags(raw: unknown): string[] {
  let list: unknown[];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') list = raw.split(',');
  else throw new HttpError(400, 'tags must be a list of strings or a comma-separated string');

  const tags: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') throw new HttpError(400, 'tags must be a list of strings');
    const tag = normalizeTag(item);
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > MAX_TAGS) throw new HttpError(400, `A post can have at most ${MAX_TAGS} tags`);
  for (const tag of tags) {
    if (tag.length > MAX_TAG_LENGTH || !TAG.test(tag)) {
      throw new HttpError(400, `Invalid tag "${tag}": use letters, digits and dashes, up to ${MAX_TAG_LENGTH} characters`);
    }
  }
  return tags;
}

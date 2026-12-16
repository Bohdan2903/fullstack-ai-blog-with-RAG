// Maps provider failures (Anthropic, Gemini, through LangChain or the AI SDK) to a status and a
// message that is safe to show. Raw upstream text is logged, never sent to the client.

// A 429 may be the per-minute limit or a used-up free (daily) quota, so no "wait a minute".
// usageGuard.ts answers with the same text while its cooldown is open.
export const RATE_LIMIT =
  'The AI provider rate limit or free quota was reached. Try again in a few minutes; posts and search still work.';
const OVERLOADED = 'The AI model is busy right now. Try again in a moment.';
const GENERIC = 'AI model request failed';

// Status code from the error itself, its cause, or the last retry of an AI SDK RetryError.
function statusOf(err, depth = 0) {
  if (!err || depth > 4) return undefined;
  const direct = err.status ?? err.statusCode ?? err.response?.status;
  if (Number.isInteger(direct)) return direct;
  return statusOf(err.lastError, depth + 1) ?? statusOf(err.cause, depth + 1);
}

// Some adapters only give a string (e.g. the errorText of a stream chunk).
function statusFromText(text = '') {
  if (/\b429\b|too many requests|quota|rate limit/i.test(text)) return 429;
  if (/\b(503|529)\b|overloaded|high demand|service unavailable/i.test(text)) return 503;
  return undefined;
}

export function classifyAiError(err) {
  const status = statusOf(err) ?? statusFromText(typeof err === 'string' ? err : err?.message);
  if (status === 429) return { status: 429, message: RATE_LIMIT };
  if (status === 503 || status === 529) return { status: 503, message: OVERLOADED };
  return { status: 502, message: GENERIC };
}

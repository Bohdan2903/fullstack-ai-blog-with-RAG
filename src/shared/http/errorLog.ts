// What goes into the logs about an error, and whether it means "a database is unreachable".
//
// Drizzle puts the query's parameters into its error message ("Failed query: ...\nparams: ..."),
// so a failed insert would log an email, a bcrypt hash or a token hash. Every log line about an
// error goes through describeError, which drops the parameters and names the database's own error.

interface ErrorLike {
  name?: string;
  message?: string;
  code?: unknown;
  cause?: unknown;
  stack?: string;
}

const asError = (value: unknown): ErrorLike | undefined =>
  typeof value === 'object' && value !== null ? (value as ErrorLike) : undefined;

const withoutParams = (text: string) => text.replace(/\nparams:[\s\S]*$/, '');

// One line, safe to log: the message without query parameters, plus the cause and its code.
export function describeError(err: unknown): string {
  const e = asError(err);
  if (!e) return String(err);
  const own = withoutParams(e.message ?? String(err));
  const cause = asError(e.cause);
  if (!cause) return `${e.name && e.name !== 'Error' ? `${e.name}: ` : ''}${own}`;
  const code = typeof cause.code === 'string' ? ` [${cause.code}]` : '';
  return `${own.split('\n')[0]} -> ${withoutParams(cause.message ?? '')}${code}`;
}

// Only the "at ..." frames of the stack: its first lines repeat the message, parameters included.
export const stackFrames = (err: unknown) =>
  (asError(err)?.stack ?? '')
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .join('\n');

// Connection failures of PostgreSQL (postgres.js, Node sockets, server shutting down or full) and
// of MongoDB. They are temporary: the client gets 503 and can retry.
const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
  '57P01', // admin_shutdown
  '57P03', // cannot_connect_now
  '53300', // too_many_connections
]);
const UNAVAILABLE_NAMES = new Set(['MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError', 'MongoNotConnectedError']);

export function isDatabaseUnavailable(err: unknown): boolean {
  for (let e = asError(err), depth = 0; e && depth < 4; e = asError(e.cause), depth++) {
    if (typeof e.code === 'string' && UNAVAILABLE_CODES.has(e.code)) return true;
    if (e.name && UNAVAILABLE_NAMES.has(e.name)) return true;
  }
  return false;
}

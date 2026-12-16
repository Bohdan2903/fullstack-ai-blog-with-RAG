// The session: the access token (memory only, never localStorage), the user, and the one place that
// refreshes the token. No React here, so api.ts, the chat transport and the auth context all share it.
import type { AuthResult, User } from '../types';

export type SessionState =
  | { status: 'loading'; user: null }
  | { status: 'anonymous'; user: null }
  | { status: 'authenticated'; user: User };

const LOADING: SessionState = { status: 'loading', user: null };
const ANONYMOUS: SessionState = { status: 'anonymous', user: null };

let accessToken: string | null = null;
let state: SessionState = LOADING;
const listeners = new Set<() => void>();

function publish(next: SessionState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

// For useSyncExternalStore. The snapshot object changes only when the session changes.
export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getSessionSnapshot = (): SessionState => state;

export const getAccessToken = (): string | null => accessToken;

export function setSession(result: AuthResult): void {
  accessToken = result.accessToken;
  publish({ status: 'authenticated', user: result.user });
}

export function clearSession(): void {
  accessToken = null;
  publish(ANONYMOUS);
}

// Restores the session from the refresh cookie (path /api/auth). The refresh token rotates on every
// call, so two refreshes at once would revoke each other's token and log the user out. Every caller
// (page load, a 401 on any request) shares the one request in flight.
let inflight: Promise<void> | null = null;

export function refreshSession(): Promise<void> {
  if (!inflight) {
    inflight = doRefresh().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

async function doRefresh(): Promise<void> {
  try {
    const res = await fetch('/api/auth/refresh', { method: 'POST' });
    if (!res.ok) {
      clearSession(); // 401 missing or expired cookie, 429 rate limit: treat as logged out
      return;
    }
    setSession((await res.json()) as AuthResult);
  } catch {
    clearSession(); // network error: the cookie cannot be used now
  }
}

function withToken(init: RequestInit, token: string | null): RequestInit {
  // init.headers may be a Headers object or a plain record (the AI SDK passes either).
  const headers = new Headers(init.headers);
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return { ...init, headers };
}

// fetch with the Bearer token. On 401 it refreshes once and retries once. Requests with
// `auth: false` (login, register, logout) never send the token and never trigger a refresh.
export async function authorizedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  { auth = true }: { auth?: boolean } = {},
): Promise<Response> {
  if (!auth) return fetch(input, init);

  const sentWith = accessToken;
  const first = await fetch(input, withToken(init, sentWith));
  if (first.status !== 401) return first;

  // Another request may have refreshed since this one left. Then just retry with the new token
  // instead of rotating the refresh token a second time.
  if (accessToken === sentWith) {
    if (sentWith === null) return first; // anonymous: there is no session to refresh
    await refreshSession();
  }
  // If the refresh failed the token is null: the retry goes out anonymous and its 401 is returned.
  return fetch(input, withToken(init, accessToken));
}

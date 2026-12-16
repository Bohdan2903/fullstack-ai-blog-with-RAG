import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './useAuth';

// Where to go after login: the page the user was sent from, if it is a path on this site.
export function returnPathFrom(state: unknown): string {
  const from = typeof state === 'object' && state !== null && 'from' in state ? state.from : undefined;
  // "//host" and "/\host" would leave the site.
  return typeof from === 'string' && /^\/(?![/\\])/.test(from) ? from : '/';
}

// Protected route: anonymous users go to /login and come back afterwards.
export default function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'anonymous') {
    const from = `${location.pathname}${location.search}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }
  return children;
}

// A one-time message passed in the router state (for example "Password changed" after a reset).
export function noticeFrom(state: unknown): string | null {
  const notice = typeof state === 'object' && state !== null && 'notice' in state ? state.notice : undefined;
  return typeof notice === 'string' && notice ? notice : null;
}

import { createContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { clearSession, getSessionSnapshot, refreshSession, setSession, subscribeSession } from './session';
import { loginRequest, logoutRequest, registerRequest } from './authApi';
import type { SessionState } from './session';
import type { User } from '../types';

export interface AuthValue {
  status: SessionState['status'];
  user: User | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, name: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthValue | null>(null);

// Holds the session for the whole app. On mount it restores the session once (StrictMode runs the
// effect twice; refreshSession shares the request, so the cookie is only rotated once).
export function AuthProvider({ children }: { children: ReactNode }) {
  const session = useSyncExternalStore(subscribeSession, getSessionSnapshot);

  useEffect(() => {
    void refreshSession();
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      status: session.status,
      user: session.user,
      login: async (email, password) => setSession(await loginRequest(email, password)),
      register: async (email, password, name) => setSession(await registerRequest(email, password, name)),
      logout: async () => {
        try {
          await logoutRequest();
        } finally {
          clearSession(); // local state is cleared even if the server call failed
        }
      },
    }),
    [session],
  );

  return (
    <AuthContext.Provider value={value}>
      {session.status === 'loading' ? <p className="status app-loading">Loading…</p> : children}
    </AuthContext.Provider>
  );
}

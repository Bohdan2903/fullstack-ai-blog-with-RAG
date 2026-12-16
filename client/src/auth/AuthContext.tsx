import { createContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { clearSession, getSessionSnapshot, refreshSession, setSession, subscribeSession } from './session';
import { getOptions, loginRequest, logoutRequest, registerRequest } from './authApi';
import type { SessionState } from './session';
import type { AuthOptions, User } from '../types';

// Until the options arrive, and when the request fails: no optional feature is offered.
export const NO_OPTIONS: AuthOptions = { google: false, email: false };

export interface AuthValue {
  status: SessionState['status'];
  user: User | null;
  // Which optional features (Google, email) the server has configured.
  options: AuthOptions;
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

  // Loaded once; a failed request counts as "nothing configured". Public, so no session needed.
  const [options, setOptions] = useState<AuthOptions>(NO_OPTIONS);
  useEffect(() => {
    let active = true;
    getOptions()
      .then((loaded) => {
        if (active) setOptions(loaded);
      })
      .catch(() => {
        if (active) setOptions(NO_OPTIONS);
      });
    return () => {
      active = false;
    };
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      status: session.status,
      user: session.user,
      options,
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
    [session, options],
  );

  return (
    <AuthContext.Provider value={value}>
      {session.status === 'loading' ? <p className="status app-loading">Loading…</p> : children}
    </AuthContext.Provider>
  );
}

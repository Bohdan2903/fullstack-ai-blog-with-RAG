// The auth endpoints (API_CONTRACT 0). Login, register and logout send no token; refresh lives in session.ts.
import { request } from '../api';
import type { AuthResult } from '../types';

export const registerRequest = (email: string, password: string, name: string): Promise<AuthResult> =>
  request<AuthResult>('/auth/register', { method: 'POST', json: { email, password, name }, auth: false });

export const loginRequest = (email: string, password: string): Promise<AuthResult> =>
  request<AuthResult>('/auth/login', { method: 'POST', json: { email, password }, auth: false });

export const logoutRequest = (): Promise<void> =>
  request<void>('/auth/logout', { method: 'POST', auth: false });

// The auth endpoints (API_CONTRACT 0 and 0.1). Only resend-verification and the deletion request
// send the access token; refresh lives in session.ts.
import { request } from '../api';
import type { AuthOptions, AuthResult, MessageResponse, VerifyEmailResponse } from '../types';

export const registerRequest = (email: string, password: string, name: string): Promise<AuthResult> =>
  request<AuthResult>('/auth/register', { method: 'POST', json: { email, password, name }, auth: false });

export const loginRequest = (email: string, password: string): Promise<AuthResult> =>
  request<AuthResult>('/auth/login', { method: 'POST', json: { email, password }, auth: false });

export const logoutRequest = (): Promise<void> =>
  request<void>('/auth/logout', { method: 'POST', auth: false });

export const getOptions = (): Promise<AuthOptions> => request<AuthOptions>('/auth/options', { auth: false });

export const verifyEmail = (token: string): Promise<VerifyEmailResponse> =>
  request<VerifyEmailResponse>('/auth/verify-email', { method: 'POST', json: { token }, auth: false });

// Sends the verification mail to the logged-in user (Bearer token, so auth stays on).
export const resendVerification = (): Promise<MessageResponse> =>
  request<MessageResponse>('/auth/resend-verification', { method: 'POST' });

export const forgotPassword = (email: string): Promise<MessageResponse> =>
  request<MessageResponse>('/auth/forgot-password', { method: 'POST', json: { email }, auth: false });

export const resetPassword = (token: string, password: string): Promise<void> =>
  request<void>('/auth/reset-password', { method: 'POST', json: { token, password }, auth: false });

// Deleting the account, in two steps (API_CONTRACT 0.1). The first needs the login; the second
// carries the token from the mail link instead, because the mail may be opened in another browser.
export const requestAccountDeletion = (): Promise<MessageResponse> =>
  request<MessageResponse>('/auth/request-account-deletion', { method: 'POST' });

export const confirmAccountDeletion = (token: string): Promise<void> =>
  request<void>('/auth/confirm-account-deletion', { method: 'POST', json: { token }, auth: false });

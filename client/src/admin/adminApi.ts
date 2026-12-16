// The admin endpoints (API_CONTRACT 0.2). The server answers 403 for non-admins; the page does not call these.
import { request } from '../api';
import type { AdminStats, AdminUser, AdminUsersPage, Role } from '../types';

export const getAdminStats = (): Promise<AdminStats> => request<AdminStats>('/admin/stats');

export interface ListAdminUsersParams {
  page?: number;
  limit?: number;
  q?: string;
}

// One page of users, newest first. q matches part of the email or name.
export const listAdminUsers = ({ page, limit, q }: ListAdminUsersParams = {}): Promise<AdminUsersPage> => {
  const params = new URLSearchParams();
  if (page && page > 1) params.set('page', String(page));
  if (limit) params.set('limit', String(limit));
  if (q) params.set('q', q);
  const qs = params.toString();
  return request<AdminUsersPage>(`/admin/users${qs ? `?${qs}` : ''}`);
};

// Returns the updated row. 409 when the user is the admin themselves, 404 when the user is gone.
export const setUserRole = (id: string, role: Role): Promise<AdminUser> =>
  request<AdminUser>(`/admin/users/${encodeURIComponent(id)}/role`, { method: 'PATCH', json: { role } });

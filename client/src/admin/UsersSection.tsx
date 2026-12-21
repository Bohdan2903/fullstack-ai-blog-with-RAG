import { useEffect, useRef, useState } from 'react';
import { ApiError, toError } from '../api';
import { ErrorBox, Loading } from '../components/Status';
import ConfirmDialog from '../components/ConfirmDialog';
import { pageWindow } from '../pagination';
import { useAuth } from '../auth/useAuth';
import { listAdminUsers, setUserRole } from './adminApi';
import type { AdminUser, AdminUsersPage, Role } from '../types';

const USERS_LIMIT = 20;
const SEARCH_DELAY_MS = 300;

function signInOf(u: AdminUser): string {
  if (u.google && u.hasPassword) return 'Password + Google';
  if (u.google) return 'Google';
  return 'Password';
}

function joinedOf(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? createdAt : date.toLocaleDateString();
}

// Previous, page numbers (with gaps) and next. Buttons, because the page is state, not the URL.
function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <nav className="mt-6 flex flex-wrap items-center justify-center gap-1.5" aria-label="User pages">
      <button type="button" className="pager-btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        ‹ Prev
      </button>
      {pageWindow(page, pages).map((p) =>
        typeof p === 'string' ? (
          <span key={p} className="text-muted px-1" aria-hidden="true">…</span>
        ) : (
          <button
            key={p}
            type="button"
            className={p === page ? 'pager-btn current' : 'pager-btn'}
            aria-current={p === page ? 'page' : undefined}
            aria-label={`Page ${p}`}
            onClick={() => onPage(p)}
          >
            {p}
          </button>
        ),
      )}
      <button type="button" className="pager-btn" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next ›
      </button>
    </nav>
  );
}

// The Users section. Its own loading and error state: a failure here does not affect the stats.
export default function UsersSection() {
  const { user } = useAuth();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<AdminUsersPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<Error | null>(null);
  // The user whose role change waits for the admin to confirm it in the dialog.
  const [confirming, setConfirming] = useState<AdminUser | null>(null);

  // Debounced search: after a pause the query is sent, and the list starts again at page 1.
  // Only a real change of the query resets the page (not the first run, not a trailing space).
  const appliedQ = useRef('');
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim();
      if (next === appliedQ.current) return;
      appliedQ.current = next;
      setQ(next);
      setPage(1);
    }, SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    listAdminUsers({ page, limit: USERS_LIMIT, q })
      .then((data) => {
        if (active) setResult(data);
      })
      .catch((err: unknown) => {
        if (active) setError(toError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [page, q, reloadKey]);

  // Runs after the dialog's confirmation; the dialog stays open, showing "Saving…", until it is done.
  async function changeRole(u: AdminUser) {
    const role: Role = u.role === 'admin' ? 'user' : 'admin';
    setBusyId(u.id);
    setActionError(null);
    try {
      const updated = await setUserRole(u.id, role);
      // Update the row in place; the rest of the page stays as it is.
      setResult((prev) =>
        prev ? { ...prev, items: prev.items.map((item) => (item.id === u.id ? updated : item)) } : prev,
      );
    } catch (err) {
      setActionError(toError(err));
      // 404: the user no longer exists, so the list is stale. Reload it.
      if (err instanceof ApiError && err.status === 404) setReloadKey((k) => k + 1);
    } finally {
      setBusyId(null);
      setConfirming(null);
    }
  }

  const granting = confirming?.role !== 'admin';

  const items = result?.items ?? [];

  return (
    <section className="mt-10" aria-labelledby="admin-users">
      <div className="flex items-center justify-between gap-4">
        <h2 id="admin-users">Users</h2>
        {result && <span className="meta">{result.total} {result.total === 1 ? 'user' : 'users'}</span>}
      </div>

      <div className="field mt-4 max-w-md">
        <label htmlFor="admin-user-search">Search by email or name</label>
        <input
          id="admin-user-search"
          type="search"
          value={search}
          placeholder="e.g. ada@example.com"
          onChange={(e) => setSearch(e.target.value)}
        />
        {loading && result && <span className="meta">Searching…</span>}
      </div>

      <ErrorBox error={actionError} />
      <ErrorBox error={error} />
      {!result && loading && !error && <Loading />}

      {result && items.length === 0 && result.total > 0 && (
        <p className="empty">
          There is no page {page}.{' '}
          <button type="button" className="link-button" onClick={() => setPage(1)}>Go to the first page.</button>
        </p>
      )}
      {result && items.length === 0 && result.total === 0 && (
        <p className="empty">{q ? `No users match “${q}”.` : 'No users yet.'}</p>
      )}

      {items.length > 0 && (
        <div className="card mt-4 overflow-x-auto">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Verified</th>
                <th scope="col">Sign-in</th>
                <th scope="col">Joined</th>
                <th scope="col"><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((u) => {
                const isSelf = user?.id === u.id;
                const isAdmin = u.role === 'admin';
                return (
                  <tr key={u.id}>
                    <td className="min-w-48 break-words">{u.email}</td>
                    <td>{u.name}</td>
                    <td>
                      <span className={isAdmin ? 'badge' : 'meta'}>{u.role}</span>
                    </td>
                    <td>{u.emailVerified ? 'Yes' : 'No'}</td>
                    <td>{signInOf(u)}</td>
                    <td className="whitespace-nowrap">{joinedOf(u.createdAt)}</td>
                    <td>
                      <span title={isSelf ? 'You cannot change your own role' : undefined}>
                        <button
                          type="button"
                          className={isAdmin ? 'link-danger' : 'link-button'}
                          disabled={isSelf || busyId === u.id}
                          onClick={() => setConfirming(u)}
                        >
                          {busyId === u.id ? 'Saving…' : isAdmin ? 'Remove admin' : 'Make admin'}
                        </button>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {result && <Pager page={result.page} pages={result.pages} onPage={setPage} />}

      <ConfirmDialog
        open={confirming !== null}
        title={granting ? 'Make this user an admin?' : 'Remove admin rights?'}
        confirmLabel={granting ? 'Make admin' : 'Remove admin'}
        tone={granting ? 'default' : 'danger'}
        busy={confirming !== null && busyId === confirming.id}
        onConfirm={() => {
          if (confirming) void changeRole(confirming);
        }}
        onCancel={() => setConfirming(null)}
      >
        {confirming && granting && (
          <p className="m-0">
            <strong className="text-ink">{confirming.name}</strong> ({confirming.email}) will be able to edit and delete
            any post, see every user and change their roles, including yours.
          </p>
        )}
        {confirming && !granting && (
          <p className="m-0">
            <strong className="text-ink">{confirming.name}</strong> ({confirming.email}) becomes a regular user. Their
            sessions end at once, so they sign in again.
          </p>
        )}
      </ConfirmDialog>
    </section>
  );
}

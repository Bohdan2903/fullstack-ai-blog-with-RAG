import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { User } from '../types';

// The signed-in user in the header: one button (initial, name, chevron) that opens a small card
// with who is signed in and the account actions. It replaces a row of name, role badge and
// "Log out" that crowded the header.
//
// A disclosure, not an ARIA menu: the panel holds a link and a button that Tab reaches in order,
// so it needs no arrow-key handling. It closes on Escape (focus back to the button), on a click
// outside, and when the route changes.
interface Props {
  user: User;
  onLogout: () => void;
}

export default function UserMenu({ user, onLogout }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const location = useLocation();

  // A new page closes the panel (the "Your account" link navigates).
  useEffect(() => setOpen(false), [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const initial = (user.name.trim()[0] ?? user.email[0] ?? '?').toUpperCase();
  const isAdmin = user.role === 'admin';

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Account menu for ${user.name}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={[
          'text-ink flex h-9 cursor-pointer items-center gap-2 rounded-full border bg-transparent py-0 pr-2 pl-0.5 transition',
          open ? 'border-line-strong bg-surface' : 'hover:bg-sunken border-transparent',
        ].join(' ')}
      >
        <span
          aria-hidden="true"
          className="bg-accent-soft text-accent grid h-8 w-8 place-items-center rounded-full font-serif text-sm font-semibold"
        >
          {initial}
        </span>
        <span className="user-name hidden max-w-32 truncate text-sm font-medium sm:inline">{user.name}</span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          aria-hidden="true"
          className={`text-muted transition ${open ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div
          id={panelId}
          className="border-line bg-surface absolute top-full right-0 z-40 mt-2 w-64 overflow-hidden rounded-xl border shadow-lg
            shadow-black/5 dark:shadow-black/40"
        >
          <div className="flex items-start gap-3 px-4 pt-4 pb-3">
            <span
              aria-hidden="true"
              className="bg-accent-soft text-accent grid h-10 w-10 shrink-0 place-items-center rounded-full font-serif font-semibold"
            >
              {initial}
            </span>
            <div className="min-w-0">
              <div className="text-ink truncate text-sm font-medium">{user.name}</div>
              <div className="text-muted truncate text-xs">{user.email}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {isAdmin && <span className="badge">admin</span>}
                {!user.emailVerified && (
                  <span className="bg-warn-soft text-warn-ink rounded-full px-2 py-0.5 text-xs">email not confirmed</span>
                )}
              </div>
            </div>
          </div>
          <div className="border-line border-t p-1.5">
            <Link
              to="/account"
              className="text-ink hover:bg-sunken block rounded-lg px-3 py-2 text-sm no-underline"
            >
              Your account
            </Link>
            {/* On a phone the nav scrolls sideways; these two are easier to reach from here. */}
            <Link to="/ask" className="text-ink hover:bg-sunken block rounded-lg px-3 py-2 text-sm no-underline sm:hidden">
              Ask the blog
            </Link>
            {isAdmin && (
              <Link to="/admin" className="text-ink hover:bg-sunken block rounded-lg px-3 py-2 text-sm no-underline sm:hidden">
                Admin
              </Link>
            )}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onLogout();
              }}
              className="text-muted hover:text-ink hover:bg-sunken block w-full cursor-pointer rounded-lg border-0 bg-transparent
                px-3 py-2 text-left text-sm"
            >
              Log out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

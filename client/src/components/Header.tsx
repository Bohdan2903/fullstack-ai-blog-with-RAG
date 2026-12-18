import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import ThemeToggle from './ThemeToggle';
import UserMenu from './UserMenu';

// Links for logged-in users only: "New post" and "Ask the blog" (the routes are guarded too).

// A nav link as a pill: filled when it is the current page.
const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  [
    'rounded-full px-3 py-1.5 text-sm no-underline transition whitespace-nowrap',
    isActive ? 'bg-accent-soft text-accent font-medium' : 'text-muted hover:text-ink hover:bg-sunken',
  ].join(' ');

export default function Header() {
  const { user, logout } = useAuth();
  const location = useLocation();
  // Carry the return path to the login and register pages. On those pages keep the one already
  // there, so switching between them does not replace it with /login.
  const onAuthPage = location.pathname === '/login' || location.pathname === '/register';
  const authState = onAuthPage ? location.state : { from: `${location.pathname}${location.search}` };

  return (
    <header className="border-line bg-paper/80 sticky top-0 z-30 border-b backdrop-blur-md">
      <div className="mx-auto flex h-14 w-full max-w-3xl items-center gap-2 px-5 sm:px-6">
        <NavLink to="/" className="text-ink mr-1 flex shrink-0 items-center gap-2 no-underline">
          {/* The mark is drawn, not an image file: no extra request and it follows the theme. */}
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" className="text-accent">
            <rect x="3" y="3" width="18" height="18" rx="5" fill="currentColor" opacity="0.15" />
            <path d="M7.5 8.5h9M7.5 12h9M7.5 15.5h5.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <span className="font-serif text-lg font-semibold tracking-tight">Posts</span>
        </NavLink>

        <nav className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          <NavLink to="/" end className={navLinkClass}>Posts</NavLink>
          {user && <NavLink to="/posts/new" className={navLinkClass}>New post</NavLink>}
          {user && <NavLink to="/ask" className={navLinkClass}>Ask the blog</NavLink>}
          {user?.role === 'admin' && <NavLink to="/admin" className={navLinkClass}>Admin</NavLink>}
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <ThemeToggle />
          {user ? (
            <UserMenu user={user} onLogout={() => void logout()} />
          ) : (
            <>
              <NavLink to="/login" state={authState} className="text-muted hover:text-ink px-2 text-sm no-underline">
                Log in
              </NavLink>
              <NavLink to="/register" state={authState} className="button small">
                Sign up
              </NavLink>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

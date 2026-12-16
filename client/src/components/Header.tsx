import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';

// Links for logged-in users only: "New post" and "Ask the blog" (the routes are guarded too).
export default function Header() {
  const { user, logout } = useAuth();
  const location = useLocation();
  // Carry the return path to the login and register pages. On those pages keep the one already
  // there, so switching between them does not replace it with /login.
  const onAuthPage = location.pathname === '/login' || location.pathname === '/register';
  const authState = onAuthPage ? location.state : { from: `${location.pathname}${location.search}` };
  return (
    <header className="topbar">
      <NavLink to="/" className="brand">Posts</NavLink>
      <nav>
        <NavLink to="/" end>Posts</NavLink>
        {user && <NavLink to="/posts/new">New post</NavLink>}
        {user && <NavLink to="/ask">Ask the blog</NavLink>}
        {user?.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
      </nav>
      <div className="account">
        {user ? (
          <>
            <span className="user-name">{user.name}</span>
            {user.role === 'admin' && <span className="badge">admin</span>}
            <button type="button" className="link-button" onClick={() => void logout()}>Log out</button>
          </>
        ) : (
          <>
            <NavLink to="/login" state={authState}>Log in</NavLink>
            <NavLink to="/register" state={authState}>Sign up</NavLink>
          </>
        )}
      </div>
    </header>
  );
}

import { NavLink, Route, Routes } from 'react-router-dom';
import PostsList from './pages/PostsList.jsx';
import PostForm from './pages/PostForm.jsx';
import PostPage from './pages/PostPage.jsx';
import AskPage from './pages/AskPage.jsx';

export default function App() {
  return (
    <>
      <header className="topbar">
        <NavLink to="/" className="brand">Posts</NavLink>
        <nav>
          <NavLink to="/" end>Posts</NavLink>
          <NavLink to="/posts/new">New post</NavLink>
          <NavLink to="/ask">Ask the blog</NavLink>
        </nav>
      </header>
      <main className="container">
        <Routes>
          <Route path="/" element={<PostsList />} />
          <Route path="/posts/new" element={<PostForm />} />
          <Route path="/posts/:id/edit" element={<PostForm />} />
          <Route path="/posts/:id" element={<PostPage />} />
          <Route path="/ask" element={<AskPage />} />
          <Route path="/ask/:threadId" element={<AskPage />} />
          <Route path="*" element={<p className="empty">Page not found.</p>} />
        </Routes>
      </main>
    </>
  );
}

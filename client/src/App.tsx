import { Route, Routes } from 'react-router-dom';
import PostsList from './pages/PostsList';
import PostForm from './pages/PostForm';
import PostPage from './pages/PostPage';
import AskPage from './pages/AskPage';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import VerifyEmailPage from './pages/VerifyEmailPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import AdminPage from './pages/AdminPage';
import AccountPage from './pages/AccountPage';
import DeleteAccountPage from './pages/DeleteAccountPage';
import Header from './components/Header';
import VerifyBanner from './components/VerifyBanner';
import RequireAuth from './auth/RequireAuth';

export default function App() {
  return (
    // min-h-screen with the footer pushed down, so a short page still fills the window.
    <div className="flex min-h-screen flex-col">
      <Header />
      <VerifyBanner />
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-8 sm:px-6">
        <Routes>
          <Route path="/" element={<PostsList />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          {/* Opened from the mail link, so it must work without a session (auth/authApi.ts). */}
          <Route path="/delete-account" element={<DeleteAccountPage />} />
          <Route path="/account" element={<RequireAuth><AccountPage /></RequireAuth>} />
          <Route path="/posts/new" element={<RequireAuth><PostForm /></RequireAuth>} />
          <Route path="/posts/:id/edit" element={<RequireAuth><PostForm /></RequireAuth>} />
          <Route path="/posts/:id" element={<PostPage />} />
          <Route path="/ask" element={<RequireAuth><AskPage /></RequireAuth>} />
          <Route path="/ask/:threadId" element={<RequireAuth><AskPage /></RequireAuth>} />
          <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      <Footer />
    </div>
  );
}

function NotFound() {
  return (
    <section className="py-16 text-center">
      <h1>Page not found</h1>
      <p className="meta mt-2">The address does not match any page of this blog.</p>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-line mt-8 border-t">
      <div className="text-muted mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 px-5 py-6 text-xs sm:px-6">
        <span>A blog with a RAG agent over its own posts.</span>
        <a
          className="hover:text-ink no-underline"
          href="https://github.com/Bohdan2903/fullstack-ai-blog-with-RAG"
          rel="noreferrer noopener"
          target="_blank"
        >
          Source on GitHub
        </a>
      </div>
    </footer>
  );
}

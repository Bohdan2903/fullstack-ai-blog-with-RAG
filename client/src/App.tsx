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
import Header from './components/Header';
import VerifyBanner from './components/VerifyBanner';
import RequireAuth from './auth/RequireAuth';

export default function App() {
  return (
    <>
      <Header />
      <VerifyBanner />
      <main className="container">
        <Routes>
          <Route path="/" element={<PostsList />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path="/posts/new" element={<RequireAuth><PostForm /></RequireAuth>} />
          <Route path="/posts/:id/edit" element={<RequireAuth><PostForm /></RequireAuth>} />
          <Route path="/posts/:id" element={<PostPage />} />
          <Route path="/ask" element={<RequireAuth><AskPage /></RequireAuth>} />
          <Route path="/ask/:threadId" element={<RequireAuth><AskPage /></RequireAuth>} />
          <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
          <Route path="*" element={<p className="empty">Page not found.</p>} />
        </Routes>
      </main>
    </>
  );
}

import { useAuth } from '../auth/useAuth';
import StatsSection from '../admin/StatsSection';
import UsersSection from '../admin/UsersSection';

// Route /admin (inside RequireAuth). Only the admin role gets the dashboard. The dashboard is a child
// component, so none of its requests run for other users.
export default function AdminPage() {
  const { user } = useAuth();
  if (user?.role !== 'admin') {
    return (
      <section>
        <h1>Admin</h1>
        <p className="empty">This page is for admins only.</p>
      </section>
    );
  }
  return <AdminDashboard />;
}

function AdminDashboard() {
  return (
    <section>
      <h1>Admin</h1>
      <p className="meta mt-1">Read-only, except for changing a user's role.</p>
      <StatsSection />
      <UsersSection />
    </section>
  );
}

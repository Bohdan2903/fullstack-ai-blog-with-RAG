import { useState } from 'react';
import { Link } from 'react-router-dom';
import { toError } from '../api';
import { requestAccountDeletion } from '../auth/authApi';
import { useAuth } from '../auth/useAuth';
import { ErrorBox } from '../components/Status';

// Route /account (inside RequireAuth): what the site knows about the logged-in user, and the one
// thing they can change here - deleting the account. Changing the password and the email are still
// to come (docs/IMPROVEMENT_PLAN.md).

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border-line flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b py-3 last:border-b-0">
      <span className="text-muted text-sm">{label}</span>
      <span className="text-ink min-w-0 text-sm break-words">{children}</span>
    </div>
  );
}

export default function AccountPage() {
  const { user, options } = useAuth();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);
  // The button is behind a confirmation step of its own, so the mail is never sent by a stray click.
  const [confirming, setConfirming] = useState(false);

  if (!user) return null;

  async function askForDeletionLink() {
    setBusy(true);
    setError(null);
    try {
      setSent((await requestAccountDeletion()).message);
      setConfirming(false);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h1>Your account</h1>
      <p className="meta mt-1">What this blog stores about you, and how to remove it.</p>

      <div className="card mt-6 px-5 py-1">
        <Row label="Name">{user.name}</Row>
        <Row label="Email">{user.email}</Row>
        <Row label="Email confirmed">{user.emailVerified ? 'Yes' : 'Not yet'}</Row>
        <Row label="Role">{user.role}</Row>
      </div>

      <h2 className="mt-10">Delete your account</h2>
      <div className="border-danger/40 bg-danger-soft/40 mt-3 rounded-xl border p-5">
        <p className="text-ink-soft text-sm leading-relaxed">
          Deleting your account removes your login, your saved chats and everything the AI remembers
          of them. <strong className="text-ink">Your posts stay on the blog</strong>, without your
          name on them — other people's links to them keep working. This cannot be undone.
        </p>
        <p className="meta mt-3">
          Want your posts gone too? <Link to="/">Delete them</Link> first, then come back here.
        </p>

        {!options.email ? (
          <p className="notice mt-4">
            Deleting an account needs a confirmation mail, and this server has no email set up.
          </p>
        ) : sent ? (
          <p className="notice mt-4" role="status">{sent}</p>
        ) : (
          <>
            <ErrorBox error={error} />
            {confirming ? (
              <div className="mt-4 flex flex-wrap items-center gap-4">
                <button type="button" className="button danger" disabled={busy} onClick={() => void askForDeletionLink()}>
                  {busy ? 'Sending…' : `Yes, email a link to ${user.email}`}
                </button>
                <button type="button" className="link-button" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </div>
            ) : (
              <button type="button" className="button secondary mt-4" onClick={() => setConfirming(true)}>
                Delete account…
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toError } from '../api';
import { confirmAccountDeletion } from '../auth/authApi';
import { clearSession } from '../auth/session';
import { ErrorBox } from '../components/Status';

const INVALID = 'This link is invalid or has expired.';

// Opened from the mail link (/delete-account?token=…). Nothing happens until the button is
// pressed: mail providers open links on their own to check them, and this is the one link that
// cannot be undone. That is also why the token is POSTed rather than read from a GET.

export default function DeleteAccountPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await confirmAccountDeletion(token);
      // The server has cleared the refresh cookie; drop the token this tab still holds.
      clearSession();
      setDone(true);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <section className="narrow py-4 text-center">
        <h1 className="text-center">Account deleted</h1>
        <p className="notice mt-6" role="status">
          Your account, your saved chats and the AI's memory of them are gone. Any posts you wrote
          are still on the blog, without your name.
        </p>
        <p className="mt-6"><Link to="/">Go to the posts</Link></p>
      </section>
    );
  }

  return (
    <section className="narrow py-4 text-center">
      <h1 className="text-center">Delete your account?</h1>

      {!token ? (
        <div className="alert mt-6" role="alert">{INVALID}</div>
      ) : (
        <>
          <div className="card mt-6 p-6 text-left">
            <p className="text-ink-soft text-sm leading-relaxed">
              This removes your login, your saved chats and everything the AI remembers of them.
              <strong className="text-ink"> Your posts stay on the blog</strong>, without your name
              on them.
            </p>
            <p className="meta mt-3">This cannot be undone.</p>
            <ErrorBox error={error} />
            <button type="button" className="button danger mt-5 w-full" disabled={busy} onClick={() => void confirm()}>
              {busy ? 'Deleting…' : 'Confirm deletion'}
            </button>
          </div>
          <p className="meta mt-5">
            Changed your mind? <Link to="/">Close this page</Link> — nothing has been deleted.
          </p>
        </>
      )}
    </section>
  );
}

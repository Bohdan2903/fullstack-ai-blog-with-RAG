import { useState } from 'react';
import { ApiError, toError } from '../api';
import { resendVerification } from '../auth/authApi';
import { refreshSession } from '../auth/session';
import { useAuth } from '../auth/useAuth';
import { isLimitedUser } from '../auth/permissions';

const LIMITS = 'Until then you get a few posts and AI requests a day, without pictures.';

const BANNER =
  'bg-warn-soft text-warn-ink border-line flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-5 py-2 text-sm sm:px-6';

// Thin banner under the header for a logged-in user whose email is not confirmed yet, with what
// that limits (server: auth/access.ts). "We sent a link" and "Send again" only when the server
// can send mail.
export default function VerifyBanner() {
  const { user, options } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  if (!user || !isLimitedUser(user)) return null;
  if (!options.email) {
    return (
      <div className={BANNER} role="status">
        <span>Your email is not confirmed. {LIMITS}</span>
      </div>
    );
  }

  async function resend() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await resendVerification();
      setMessage({ text: res.message, isError: false });
    } catch (err) {
      // 409: the email is verified already (another tab or the link). Refresh so the banner goes away.
      if (err instanceof ApiError && err.status === 409) await refreshSession();
      setMessage({ text: toError(err).message, isError: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={BANNER} role="status">
      <span>Confirm your email: we sent a link to {user.email}. {LIMITS}</span>
      <button
        type="button"
        className="cursor-pointer border-0 bg-transparent p-0 text-sm font-semibold underline underline-offset-2 disabled:opacity-55"
        disabled={busy}
        onClick={() => void resend()}
      >
        {busy ? 'Sending…' : 'Send again'}
      </button>
      {message && <span className={message.isError ? 'font-medium' : 'opacity-80'}>{message.text}</span>}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toError } from '../api';
import { verifyEmail } from '../auth/authApi';
import { getSessionSnapshot, refreshSession } from '../auth/session';

const INVALID = 'This link is invalid or has expired.';

type Result = { ok: true } | { ok: false; message: string };

// Opened from the mail link (/verify-email?token=...). The token is single use, so it is POSTed once.
export default function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [result, setResult] = useState<Result | null>(null);
  // StrictMode runs the effect twice in development (mount, unmount, mount) with the same ref.
  // Remembering the token already sent makes the second run a no-op, so the POST happens once.
  const startedFor = useRef<string | null>(null);

  useEffect(() => {
    if (startedFor.current === token) return;
    startedFor.current = token;
    if (!token) {
      setResult({ ok: false, message: INVALID });
      return;
    }
    verifyEmail(token)
      .then(async () => {
        // A logged-in user gets the new emailVerified flag from a refresh (the verify call does not log in).
        if (getSessionSnapshot().status === 'authenticated') await refreshSession();
        setResult({ ok: true });
      })
      .catch((err: unknown) => setResult({ ok: false, message: toError(err).message }));
  }, [token]);

  return (
    <section className="narrow py-4">
      <h1 className="text-center">Confirm your email</h1>
      {result === null && <p className="status">Confirming your email…</p>}
      {result?.ok && (
        <>
          <div className="notice" role="status">Your email is confirmed. Thank you!</div>
          <p><Link to="/">Go to the posts</Link></p>
        </>
      )}
      {result && !result.ok && (
        <>
          <div className="alert" role="alert">{result.message}</div>
          <p><Link to="/">Go to the posts</Link></p>
        </>
      )}
    </section>
  );
}

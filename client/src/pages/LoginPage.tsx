import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { noticeFrom, returnPathFrom } from '../auth/RequireAuth';
import { fieldErrorsOf, validateLogin } from '../auth/validation';
import type { FieldErrors } from '../auth/validation';
import Field from '../components/Field';
import GoogleButton from '../components/GoogleButton';
import { ErrorBox } from '../components/Status';
import { toError } from '../api';

// Messages for the ?error= values the Google callback redirects back with (API_CONTRACT 0.1).
const GOOGLE_ERRORS = new Map<string, string>([
  ['google', 'Google sign-in failed. Try again.'],
  ['google_unavailable', 'Google sign-in is not available right now.'],
]);

export default function LoginPage() {
  const { login, user, options } = useAuth();
  const location = useLocation();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  // After login the user object appears; go back to where they came from (same target as below).
  if (user) return <Navigate to={returnPathFrom(location.state)} replace />;

  const notice = noticeFrom(location.state);
  const googleMessage = GOOGLE_ERRORS.get(params.get('error') ?? '');

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const cleanEmail = email.trim();
    const problems = validateLogin(cleanEmail, password);
    setFieldErrors(problems);
    setError(null);
    if (Object.keys(problems).length > 0) return;

    setBusy(true);
    try {
      await login(cleanEmail, password); // the re-render above navigates away
    } catch (err) {
      const mapped = fieldErrorsOf(err);
      setFieldErrors(mapped);
      // Show the server's message unless it is already shown next to a field.
      setError(Object.keys(mapped).length > 0 ? null : toError(err));
      setBusy(false);
    }
  }

  return (
    <section className="narrow py-4">
      <h1 className="text-center">Log in</h1>
      {notice && <div className="notice" role="status">{notice}</div>}
      <ErrorBox error={error ?? (googleMessage ? new Error(googleMessage) : null)} />
      <form className="form card mt-6 p-6" onSubmit={onSubmit} noValidate>
        <Field label="Email" name="email" type="email" autoComplete="email" value={email} onChange={setEmail} error={fieldErrors.email} />
        <Field label="Password" name="password" type="password" autoComplete="current-password" value={password} onChange={setPassword} error={fieldErrors.password} />
        {options.email && (
          <p className="-mt-2 text-right text-sm">
            <Link to="/forgot-password">Forgot password?</Link>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" className="button" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
          <Link to="/register" state={location.state}>Create an account</Link>
        </div>
      </form>
      <div className="mt-6 grid gap-3">
        <div className="border-line text-muted flex items-center gap-3 border-t pt-4 text-xs">
          <span className="mx-auto -mt-7 bg-paper px-2">or</span>
        </div>
        <GoogleButton returnPath={returnPathFrom(location.state)} />
      </div>
    </section>
  );
}

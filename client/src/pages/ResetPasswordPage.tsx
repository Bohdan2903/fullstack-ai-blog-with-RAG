import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toError } from '../api';
import { resetPassword } from '../auth/authApi';
import { fieldErrorsOf, validateNewPassword } from '../auth/validation';
import type { NewPasswordErrors } from '../auth/validation';
import Field from '../components/Field';
import { ErrorBox } from '../components/Status';

const INVALID = 'This link is invalid or has expired.';

// Opened from the mail link (/reset-password?token=...). A missing token is the same error as a bad one.
export default function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<NewPasswordErrors>({});
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const problems = validateNewPassword(password, confirm);
    setFieldErrors(problems);
    setError(null);
    if (problems.password || problems.confirm) return;

    setBusy(true);
    try {
      await resetPassword(token, password);
      // The session ends on the server, so the user logs in again with the new password.
      navigate('/login', { replace: true, state: { notice: 'Password changed. Log in with your new password.' } });
    } catch (err) {
      const mapped = fieldErrorsOf(err);
      setFieldErrors({ password: mapped.password });
      // "invalid or expired" has no field: show it at the top, with a way to get a new link.
      setError(mapped.password ? null : toError(err));
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <section className="narrow py-4">
        <h1 className="text-center">Choose a new password</h1>
        <div className="alert" role="alert">{INVALID}</div>
        <p><Link to="/forgot-password">Request a new reset link</Link></p>
      </section>
    );
  }

  return (
    <section className="narrow py-4">
      <h1 className="text-center">Choose a new password</h1>
      <ErrorBox error={error} />
      <form className="form card mt-6 p-6" onSubmit={onSubmit} noValidate>
        <Field label="New password" name="password" type="password" autoComplete="new-password" value={password} onChange={setPassword} error={fieldErrors.password} />
        <Field label="Confirm password" name="confirm" type="password" autoComplete="new-password" value={confirm} onChange={setConfirm} error={fieldErrors.confirm} />
        <p className="meta">The password must be 8 to 72 characters.</p>
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" className="button" disabled={busy}>{busy ? 'Saving…' : 'Set new password'}</button>
        </div>
        {error && <p className="meta"><Link to="/forgot-password">Request a new reset link</Link></p>}
      </form>
    </section>
  );
}

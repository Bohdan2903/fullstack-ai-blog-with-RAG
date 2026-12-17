import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { toError } from '../api';
import { forgotPassword } from '../auth/authApi';
import { fieldErrorsOf, validateForgot } from '../auth/validation';
import type { FieldErrors } from '../auth/validation';
import Field from '../components/Field';
import { ErrorBox } from '../components/Status';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<Error | null>(null);
  // The server's 202 message, shown in place of the form.
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const problems = validateForgot(email);
    setFieldErrors(problems);
    setError(null);
    if (Object.keys(problems).length > 0) return;

    setBusy(true);
    try {
      const res = await forgotPassword(email.trim());
      setSent(res.message);
    } catch (err) {
      const mapped = fieldErrorsOf(err);
      setFieldErrors(mapped);
      // 429 and 503 come with a message and no field: show it at the top.
      setError(Object.keys(mapped).length > 0 ? null : toError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="narrow py-4">
      <h1 className="text-center">Forgot password</h1>
      {sent ? (
        <>
          <div className="notice" role="status">{sent}</div>
          <p><Link to="/login">Back to log in</Link></p>
        </>
      ) : (
        <>
          <ErrorBox error={error} />
          <form className="form card mt-6 p-6" onSubmit={onSubmit} noValidate>
            <p className="meta">Enter the email of your account and we will send you a link to choose a new password.</p>
            <Field label="Email" name="email" type="email" autoComplete="email" value={email} onChange={setEmail} error={fieldErrors.email} />
            <div className="flex flex-wrap items-center gap-4">
              <button type="submit" className="button" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
              <Link to="/login">Back to log in</Link>
            </div>
          </form>
        </>
      )}
    </section>
  );
}

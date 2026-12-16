import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { returnPathFrom } from '../auth/RequireAuth';
import { fieldErrorsOf, validateLogin } from '../auth/validation';
import type { FieldErrors } from '../auth/validation';
import Field from '../components/Field';
import { ErrorBox } from '../components/Status';
import { toError } from '../api';

export default function LoginPage() {
  const { login, user } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  // After login the user object appears; go back to where they came from (same target as below).
  if (user) return <Navigate to={returnPathFrom(location.state)} replace />;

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
    <section className="narrow">
      <h1>Log in</h1>
      <ErrorBox error={error} />
      <form className="form" onSubmit={onSubmit} noValidate>
        <Field label="Email" name="email" type="email" autoComplete="email" value={email} onChange={setEmail} error={fieldErrors.email} />
        <Field label="Password" name="password" type="password" autoComplete="current-password" value={password} onChange={setPassword} error={fieldErrors.password} />
        <div className="row">
          <button type="submit" className="button" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
          <Link to="/register" state={location.state}>Create an account</Link>
        </div>
      </form>
    </section>
  );
}

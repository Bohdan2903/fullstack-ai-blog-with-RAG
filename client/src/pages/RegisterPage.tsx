import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { returnPathFrom } from '../auth/RequireAuth';
import GoogleButton from '../components/GoogleButton';
import { fieldErrorsOf, validateRegister } from '../auth/validation';
import type { FieldErrors } from '../auth/validation';
import Field from '../components/Field';
import { ErrorBox } from '../components/Status';
import { toError } from '../api';

export default function RegisterPage() {
  const { register, user } = useAuth();
  const location = useLocation();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<Error | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={returnPathFrom(location.state)} replace />;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const problems = validateRegister(email, password, name);
    setFieldErrors(problems);
    setError(null);
    if (Object.keys(problems).length > 0) return;

    setBusy(true);
    try {
      await register(email.trim(), password, name.trim());
    } catch (err) {
      const mapped = fieldErrorsOf(err);
      setFieldErrors(mapped);
      // 409 (email taken) and 429 come with a message and no field: show it at the top.
      setError(Object.keys(mapped).length > 0 ? null : toError(err));
      setBusy(false);
    }
  }

  return (
    <section className="narrow py-4">
      <h1 className="text-center">Sign up</h1>
      <ErrorBox error={error} />
      <form className="form card mt-6 p-6" onSubmit={onSubmit} noValidate>
        <Field label="Name" name="name" autoComplete="name" value={name} onChange={setName} error={fieldErrors.name} />
        <Field label="Email" name="email" type="email" autoComplete="email" value={email} onChange={setEmail} error={fieldErrors.email} />
        <Field label="Password" name="password" type="password" autoComplete="new-password" value={password} onChange={setPassword} error={fieldErrors.password} />
        <p className="meta">The password must be 8 to 72 characters.</p>
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" className="button" disabled={busy}>{busy ? 'Creating account…' : 'Sign up'}</button>
          <Link to="/login" state={location.state}>I have an account</Link>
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

export function Loading({ children = 'Loading…' }) {
  return <p className="status">{children}</p>;
}

export function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="alert" role="alert">{error.message || String(error)}</div>;
}

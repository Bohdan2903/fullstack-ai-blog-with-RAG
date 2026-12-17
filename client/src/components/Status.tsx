import type { ReactNode } from 'react';

export function Loading({ children = 'Loading…' }: { children?: ReactNode }) {
  return (
    <p className="status flex items-center gap-2">
      {/* The spinner is a bordered circle, so it needs no image and no extra markup. */}
      <span
        className="border-line border-t-accent inline-block h-3.5 w-3.5 animate-spin rounded-full border-2"
        aria-hidden="true"
      />
      {children}
    </p>
  );
}

export function ErrorBox({ error }: { error: Error | null | undefined }) {
  if (!error) return null;
  return (
    <div className="alert flex items-start gap-2" role="alert">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="mt-0.5 shrink-0" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5.5M12 16.2v.3" strokeLinecap="round" />
      </svg>
      <span>{error.message || String(error)}</span>
    </div>
  );
}

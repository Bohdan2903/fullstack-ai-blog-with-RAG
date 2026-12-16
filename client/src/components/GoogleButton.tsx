import { useAuth } from '../auth/useAuth';

// "Continue with Google": a full-page navigation (the server answers with a redirect to Google),
// so it is not a fetch. Hidden when the server has no Google sign-in configured.
export default function GoogleButton({ returnPath }: { returnPath: string }) {
  const { options } = useAuth();
  if (!options.google) return null;
  return (
    <button
      type="button"
      className="button button-google"
      onClick={() => window.location.assign(`/api/auth/google?returnTo=${encodeURIComponent(returnPath)}`)}
    >
      Continue with Google
    </button>
  );
}

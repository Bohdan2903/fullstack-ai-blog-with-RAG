import { useSyncExternalStore } from 'react';
import {
  getThemeSnapshot,
  nextThemePreference,
  setThemePreference,
  subscribeTheme,
} from '../theme';
import type { ThemePreference } from '../theme';

// One button that cycles system → light → dark. The icons are inline SVG: the production CSP
// allows no external files, and three small paths are cheaper than an icon package.
const ICONS: Record<ThemePreference, { label: string; path: string }> = {
  system: { label: 'Theme: follows your system', path: 'M12 3a9 9 0 0 0 0 18V3Z' },
  light: {
    label: 'Theme: light',
    path: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-14v2m0 14v2M3 12h2m14 0h2M5.6 5.6l1.4 1.4m10 10 1.4 1.4m0-12.8-1.4 1.4m-10 10-1.4 1.4',
  },
  dark: { label: 'Theme: dark', path: 'M20 13.5A8.5 8.5 0 1 1 10.5 4a7 7 0 0 0 9.5 9.5Z' },
};

export default function ThemeToggle() {
  const preference = useSyncExternalStore(subscribeTheme, getThemeSnapshot, () => 'system' as ThemePreference);
  const icon = ICONS[preference];

  return (
    <button
      type="button"
      className="text-muted hover:text-ink hover:bg-sunken grid h-9 w-9 cursor-pointer place-items-center
        rounded-lg border-0 bg-transparent transition"
      // The current theme is in the label, so a screen reader hears it without a visible caption.
      aria-label={`${icon.label}. Switch to ${nextThemePreference()}.`}
      title={icon.label}
      onClick={() => setThemePreference(nextThemePreference())}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {preference === 'system' && <circle cx="12" cy="12" r="9" />}
        <path d={icon.path} fill={preference === 'system' ? 'currentColor' : 'none'} />
      </svg>
    </button>
  );
}

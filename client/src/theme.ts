// The colour theme. "system" follows the operating system; "light" and "dark" override it. The
// choice is kept in localStorage and applied as <html data-theme="…">, which is what the `dark:`
// variant in styles.css selects on. No React here, so main.tsx can apply the theme before the
// first render and the page never flashes the wrong one.

export type ThemePreference = 'light' | 'dark' | 'system';
type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'theme';
const PREFERENCES: ThemePreference[] = ['system', 'light', 'dark'];

const listeners = new Set<() => void>();
let preference: ThemePreference = 'system';

const darkQuery = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: dark)');

const isPreference = (value: unknown): value is ThemePreference =>
  typeof value === 'string' && (PREFERENCES as string[]).includes(value);

// localStorage throws in a browser that blocks site data; the default is used then.
function readStored(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isPreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

function resolveTheme(pref: ThemePreference = preference): ResolvedTheme {
  if (pref !== 'system') return pref;
  return darkQuery().matches ? 'dark' : 'light';
}

function apply(): void {
  document.documentElement.dataset.theme = resolveTheme();
  listeners.forEach((listener) => listener());
}

// Called once from main.tsx, before React renders.
export function startTheme(): void {
  preference = readStored();
  apply();
  // While the preference is "system", follow the operating system as the user changes it.
  darkQuery().addEventListener('change', () => {
    if (preference === 'system') apply();
  });
}

export function setThemePreference(next: ThemePreference): void {
  preference = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Not remembered for the next visit, but applied for this one.
  }
  apply();
}

// system → light → dark → system, so one button covers all three.
export function nextThemePreference(): ThemePreference {
  const index = PREFERENCES.indexOf(preference);
  return PREFERENCES[(index + 1) % PREFERENCES.length] ?? 'system';
}

export const getThemeSnapshot = (): ThemePreference => preference;

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

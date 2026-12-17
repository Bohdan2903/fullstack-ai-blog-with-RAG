import { defineConfig, devices } from '@playwright/test';

// Browser tests for the main paths of the app: sign-up and login, writing a post, what another
// user may do with it, and a saved chat. See e2e/README.md for how to run them.
//
// Nothing here may spend quota or send mail (CLAUDE.md): the API starts with the model keys, SMTP
// and Google blanked, and the AI endpoints are answered by the browser-level stubs in
// e2e/aiStub.ts, so no model is ever reached and CI does not depend on one.
//
// Both servers are started by Playwright. The API needs a MongoDB; PostgreSQL is not needed,
// because an empty DATABASE_URL makes it use PGlite in a local directory.

const API_PORT = Number(process.env.E2E_API_PORT || 5051);
const CLIENT_PORT = Number(process.env.E2E_CLIENT_PORT || 5174);
const BASE_URL = `http://127.0.0.1:${CLIENT_PORT}`;

// `node src/index.ts` does not read .env (only npm run dev does), so these are the whole
// environment of the API under test, and the real credentials cannot leak into it.
const apiEnv: Record<string, string> = {
  PORT: String(API_PORT),
  NODE_ENV: 'development',
  DB_URL: process.env.E2E_DB_URL || 'mongodb://127.0.0.1:27017/posts_e2e',
  // Empty: users and refresh tokens go to PGlite in PGLITE_DIR, not to a PostgreSQL server.
  DATABASE_URL: '',
  PGLITE_DIR: '.data/e2e-pglite',
  JWT_SECRET: 'e2e-only-jwt-secret-at-least-32-characters',
  BCRYPT_COST: '4',
  // No model, no mail, no Google sign-in.
  ANTHROPIC_API_KEY: '',
  GEMINI_API_KEY: '',
  AI_ENABLED: 'false',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  // A run signs several accounts up from one address and writes several posts with them.
  AUTH_RATE_LIMIT_PER_MINUTE: '0',
  UNVERIFIED_POSTS_PER_DAY: '0',
};

export default defineConfig({
  testDir: './e2e',
  // The suite shares one MongoDB and one PGlite directory, so the files run one after another.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  timeout: 30_000,
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node src/index.ts',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env: apiEnv,
      // Starting the API loads the local embedding model, which is downloaded on a cold machine.
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // --host is explicit: vite binds "localhost", which resolves to ::1 on some machines
      // while the url below is polled over IPv4, and the server then looks like it never started.
      command: `npm --prefix client run dev -- --host 127.0.0.1 --port ${CLIENT_PORT} --strictPort`,
      url: BASE_URL,
      // The dev server proxies /api to the API above, so the browser sees one origin.
      env: { API_URL: `http://127.0.0.1:${API_PORT}` },
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});

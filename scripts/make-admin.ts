// npm run auth:make-admin -- someone@example.com [--revoke]
// Gives (or with --revoke, takes away) the admin role. Registration never creates admins, so the
// first one is made here. Uses DATABASE_URL (or the local PGlite database when it is unset). The
// change applies on the user's next token refresh (at most 15 minutes) or login.
import { closeDb, initDb } from '../src/modules/auth/db/index.ts';
import AuthService from '../src/modules/auth/auth.service.ts';

async function main() {
  const email = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!email) throw new Error('usage: npm run auth:make-admin -- <email> [--revoke]');
  const role = process.argv.includes('--revoke') ? 'user' : 'admin';
  await initDb();
  try {
    const user = await AuthService.setRole(email, role);
    if (!user) throw new Error(`No user with email ${email}`);
    console.log(`${user.email} is now ${user.role}`);
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error('auth:make-admin failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

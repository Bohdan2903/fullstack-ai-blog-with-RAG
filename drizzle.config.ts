import { defineConfig } from 'drizzle-kit';

// `npm run db:generate` writes SQL migrations from the schema; it needs no database. The app
// applies them on start (src/modules/auth/db/client.ts). Never point drizzle-kit push/migrate at
// production by hand.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/modules/auth/db/schema.ts',
  out: './src/modules/auth/db/migrations',
});

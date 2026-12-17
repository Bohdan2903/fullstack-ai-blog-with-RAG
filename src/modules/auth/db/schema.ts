import { pgTable, uuid, text, timestamp, index, uniqueIndex, check, primaryKey } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Users and their refresh tokens live in PostgreSQL. Posts, vectors and chats stay in MongoDB and
// point at a user by `authorId` / `userId` (the uuid below).

export const ROLES = ['user', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Stored lower-cased; unique.
    email: text('email').notNull(),
    name: text('name').notNull(),
    // Null for users who signed up with Google and never set a password.
    passwordHash: text('password_hash'),
    // Set when the user opens the link from the verification mail, signs in with Google, or resets
    // the password through a mail link.
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    role: text('role').$type<Role>().notNull().default('user'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('users_email_unique').on(t.email),
    check('users_role_check', sql`${t.role} in ('user', 'admin')`),
  ],
);

// One row per issued refresh token. Only a SHA-256 hash of the token is stored. Rotating a token
// marks its row used and inserts a new one in the same family (one family per login). A used
// token presented again means it was copied: the whole family is revoked (auth.service.ts).
// Deleting a user deletes their tokens.
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    familyId: uuid('family_id').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('refresh_tokens_hash_unique').on(t.tokenHash),
    index('refresh_tokens_user_idx').on(t.userId),
    index('refresh_tokens_family_idx').on(t.familyId),
  ],
);

// Single-use links sent by mail: verify the email (24 hours), reset the password (1 hour) or
// confirm deleting the account (15 minutes). Only a SHA-256 hash of the token is stored; using a
// token deletes its row. Lifetimes live in accountMail.service.ts.
export const EMAIL_TOKEN_PURPOSES = ['verify', 'reset', 'delete'] as const;
export type EmailTokenPurpose = (typeof EMAIL_TOKEN_PURPOSES)[number];

export const emailTokens = pgTable(
  'email_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose').$type<EmailTokenPurpose>().notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('email_tokens_hash_unique').on(t.tokenHash),
    index('email_tokens_user_idx').on(t.userId, t.purpose),
    check('email_tokens_purpose_check', sql`${t.purpose} in ('verify', 'reset', 'delete')`),
  ],
);

// Sign-in accounts at other providers (Google), linked to a user. One provider account belongs to
// one user.
export const oauthAccounts = pgTable(
  'oauth_accounts',
  {
    provider: text('provider').notNull(),
    providerUserId: text('provider_user_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerUserId] }), index('oauth_accounts_user_idx').on(t.userId)],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

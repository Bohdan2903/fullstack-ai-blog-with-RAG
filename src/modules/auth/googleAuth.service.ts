import { and, eq } from 'drizzle-orm';
import { getDb } from './db/index.ts';
import { oauthAccounts, refreshTokens, users, type User } from './db/schema.ts';
import AuthService, { type Session } from './auth.service.ts';
import type { GoogleProfile } from './google.ts';

const PROVIDER = 'google';

export class GoogleSignInError extends Error {}

// A display name that fits the users table: Google's name, or the part of the email before "@".
const displayName = (profile: GoogleProfile) => (profile.name.trim() || profile.email.split('@')[0] || 'User').slice(0, 50);

class GoogleAuthService {
  // Finds or creates the user for a verified Google profile and starts a session:
  //   - a Google account seen before: its user;
  //   - else a user with the same email, if Google says the email is verified. If that user never
  //     verified the address, whoever set its password never proved they own it: the password is
  //     removed and its sessions end, so only the address owner keeps access;
  //   - else a new user with a verified email and no password.
  async signIn(profile: GoogleProfile): Promise<Session> {
    const db = getDb();
    return db.transaction(async (tx) => {
      const [linked] = await tx
        .select({ user: users })
        .from(oauthAccounts)
        .innerJoin(users, eq(users.id, oauthAccounts.userId))
        .where(and(eq(oauthAccounts.provider, PROVIDER), eq(oauthAccounts.providerUserId, profile.sub)))
        .limit(1);
      if (linked) return AuthService.issueSession(tx, linked.user);

      if (!profile.emailVerified) throw new GoogleSignInError('Google has not verified this email');

      let user: User | undefined;
      const [existing] = await tx.select().from(users).where(eq(users.email, profile.email)).limit(1);
      if (existing) {
        if (existing.emailVerifiedAt) {
          user = existing;
        } else {
          [user] = await tx
            .update(users)
            .set({ passwordHash: null, emailVerifiedAt: new Date() })
            .where(eq(users.id, existing.id))
            .returning();
          await tx.delete(refreshTokens).where(eq(refreshTokens.userId, existing.id));
        }
      } else {
        [user] = await tx
          .insert(users)
          .values({ email: profile.email, name: displayName(profile), passwordHash: null, emailVerifiedAt: new Date(), role: 'user' })
          .returning();
      }
      if (!user) throw new GoogleSignInError('The user could not be saved');
      await tx.insert(oauthAccounts).values({ provider: PROVIDER, providerUserId: profile.sub, userId: user.id, email: profile.email });
      return AuthService.issueSession(tx, user);
    });
  }
}

export default new GoogleAuthService();

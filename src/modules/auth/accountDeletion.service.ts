import { and, eq } from 'drizzle-orm';
import { getDb } from './db/index.ts';
import { emailTokens, users } from './db/schema.ts';
import { hashRefreshToken as hashToken } from './tokens.ts';
import AiService from '../ai/ai.service.ts';
import PostService from '../posts/posts.service.ts';

// Deleting one account, across both databases. The rules behind it are in docs/DATA_OWNERSHIP.md:
// the posts stay on the blog without the author's name, everything private goes.
//
// There is no transaction across MongoDB and PostgreSQL, so the order is what makes an interrupted
// run safe, and every step is written to be re-runnable:
//
//   1. the agent's memory and the saved chats (MongoDB)   - private, nobody else can see them
//   2. the posts lose the author's name and id (MongoDB)  - public content stays, identity goes
//   3. the account row (PostgreSQL), in one transaction with the link that authorised it
//
// PostgreSQL goes last on purpose. A crash before step 3 leaves an account that still works and a
// link that still works, so the user presses the button again and the run finishes - the parts
// already done are no-ops. The other order would leave an account nobody can log into, with data
// only an operator could finish removing.
//
// Deleting the users row cascades in PostgreSQL to the refresh tokens, the mail tokens and the
// linked Google account, so every session ends with it. An access token already issued stays valid
// until it expires (15 minutes), the same window as a role change.

export interface DeletionResult {
  posts: number;
  chats: number;
}

class AccountDeletionService {
  // `token` is the deletion link that authorised this. It is used up in the same transaction as
  // the account, so it works exactly as long as there is still something to delete.
  async deleteAccount(userId: string, token: string): Promise<DeletionResult> {
    const chats = await AiService.deleteUserData(userId);
    const posts = await PostService.anonymizeAuthor(userId);
    await getDb().transaction(async (tx) => {
      await tx.delete(emailTokens).where(and(eq(emailTokens.tokenHash, hashToken(token)), eq(emailTokens.purpose, 'delete')));
      await tx.delete(users).where(eq(users.id, userId));
    });
    console.log(`[auth] account ${userId} deleted: ${posts} post(s) anonymized, ${chats} chat(s) removed`);
    return { posts, chats };
  }
}

export default new AccountDeletionService();

# Two databases, one user: ownership and deletion rules

**Status:** account deletion is implemented (`src/modules/auth/accountDeletion.service.ts`,
`tests/account-deletion.test.ts`). The name-change rule and the orphan sweep are still to build
(`docs/IMPROVEMENT_PLAN.md`, Stage 4 → Account).

## Context

The project stores a user in one database and everything they write in another:

| Data | Where | How the user is referenced |
|---|---|---|
| Users, refresh tokens, email tokens, OAuth accounts | PostgreSQL | `users.id` (uuid) - the source of truth |
| Posts | MongoDB `posts` | `authorId` (string copy of `users.id`) **and** `author` (display name, copied at write time) |
| RAG chunks | MongoDB `post_chunks` | `authorId` and `author`, copied onto every chunk |
| Chat transcripts | MongoDB `chat_threads` | `_id` is `<userId>:<threadId>`, plus a `userId` field |
| Agent memory | MongoDB, LangGraph checkpoints | thread key `<userId>:<threadId>` (`memoryKey` in `ai.service.ts`) |
| Index jobs | MongoDB `index_jobs` | none (keyed by post id) |
| Uploaded pictures | disk volume, or S3 | none (the post holds the file name) |
| Voice messages | not stored: sent to the model once, then dropped | - (the transcript is the turn's question) |

There is no foreign key between the two databases and there cannot be one. Nothing today removes a
user, so the inconsistency is only latent - but a `DELETE /api/auth/me` written without these rules
would leave posts pointing at a user id that no longer exists, chat transcripts nobody can reach,
and the deleted person's name still printed under every post and every RAG citation.

Two further facts shape the decision:

- `author` is **denormalized**: the display name is copied into each post, and from there into each
  chunk. Retrieval filters by `authorId` (never by name), but what the UI and the agent's citations
  *show* comes from those copies.
- A post is public content with incoming links; a chat transcript is private to one person.

## Decision

### 1. Deleting an account anonymizes the posts and erases the personal data

| Data | On account deletion |
|---|---|
| `users` row | deleted, with its refresh tokens, email tokens and OAuth accounts (cascade in PostgreSQL) |
| Posts | **kept**: `authorId` removed, `author` → `"Deleted user"` - exactly the shape of a post written before logins existed |
| Post pictures | kept with the post |
| RAG chunks of those posts | re-indexed, so `authorId`/`author` match the anonymized post |
| Chat transcripts | deleted |
| Agent memory (checkpoints) | deleted |

Why posts stay: they are the blog. Deleting them breaks every link that points at them, empties the
RAG for everyone and loses content the author published deliberately. Anonymizing removes what is
personal - the identity - and keeps what is public. A user who wants their posts gone deletes them
first; the UI must say so before it asks to confirm.

A legacy post without an `authorId` is already in the anonymized state, and the code already treats
it that way: only an admin may change it (`canEdit` in `posts.service.ts`).

### 2. Changing a display name updates the copies

The name is shown as "by X" on every post and next to every RAG citation. A copy that is never
refreshed would show the old name forever, which reads as a different person rather than as
history. So a name change:

1. updates `users.name` in PostgreSQL;
2. updates `author` on every post with that `authorId`;
3. queues a reindex for each of those posts, so the chunk metadata follows.

Step 3 is cheap now: the index queue takes one job per post, collapses repeats and survives a
restart (`src/modules/posts/indexQueue.ts`). The names in old chat transcripts are **not** rewritten
- a transcript is a record of what was said at the time.

### 3. Both operations are ordered so a crash is recoverable

There is no transaction across two databases, so the order is chosen to make every intermediate
state safe, and each step is idempotent and re-runnable.

Deletion, as built:

1. Delete the chat transcripts and the agent checkpoints for that `userId` (MongoDB). They are
   private; nobody else can see them, so they go first.
2. Anonymize the posts (`author` → "Deleted user", `authorId` removed) and queue a reindex of each
   (MongoDB).
3. Delete the `users` row (PostgreSQL), in the same transaction as the mail token that authorised
   it. PostgreSQL cascades to the refresh tokens, the remaining mail tokens and the linked Google
   account, so every session ends with it.

**PostgreSQL goes last on purpose.** An earlier draft of this document put it first, on the
reasoning that an account nobody can log into is the safest intermediate state. Building it showed
the opposite: a crash before step 3 as ordered above leaves an account that still works *and* a
link that still works, so the person presses the button again and the run finishes - the steps
already done are no-ops. Deleting the account first would leave data that only an operator could
finish removing, and the orphan sweep below does not exist yet. The window is milliseconds either
way; the difference is who can repair it.

An access token already issued stays valid until it expires (15 minutes), the same window as a
role change. The refresh token is gone, so no session outlives that.

Name change: update PostgreSQL first, then the posts, then queue the reindexes. A crash leaves a
stale name on some posts, which the sweep also repairs.

### 4. An orphan sweep is the safety net

A script (`npm run posts:check-authors`, to be written) that:

- lists posts whose `authorId` matches no user in PostgreSQL, and anonymizes them on `--fix`;
- lists posts whose `author` differs from the user's current name, and corrects them on `--fix`;
- lists `chat_threads` whose `userId` matches no user, and deletes them on `--fix`.

It is the recovery path for every crash above, and the thing to run after any manual database work.
It must be safe to run twice.

### 5. pgvector is not needed for this

Moving everything into PostgreSQL and the vectors into pgvector would give real foreign keys and
make all of the above a cascade. It is the right long-term shape, and it is a rewrite of the
storage layer, the RAG and the deployment. The rules above are what the current split needs, and
they stay useful afterwards: a reindex after a name change is required either way.

## Consequences

- "Delete account" is a job of three steps, not a single query, and it is retryable by design.
- The anonymized author is a user-visible string. `"Deleted user"` goes in one constant, used by
  the deletion job and by the orphan sweep, so the two can never disagree.
- Admin statistics that count posts per author will count anonymized posts under one bucket. That
  is accepted.
- The RAG can return a chunk whose author was deleted; its citation shows "Deleted user" and still
  links to the post. Nothing needs special handling at query time.
- `tests/account-deletion.test.ts` covers an interrupted run by doing step 2 on its own and then
  letting the link finish the job.

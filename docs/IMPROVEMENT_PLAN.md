# Improvement plan

From a review of the project (security, stack, logic) on 2026-12-16. At the time of the review `npm test` passed 110/110, `typecheck` had no errors and `npm audit --omit=dev` found no vulnerabilities.

## Stage 1. Urgent fixes

Small changes that close the main risks for the live demo.

- [x] **Unverified accounts get full access.** Sign-up returns a session at once, and the AI routes and post writes only need `requireAuth`. About 7 throwaway sign-ups use up the demo's whole daily AI budget (30 per user / 200 for the app), and the limit of 10 sign-ups a minute per IP barely slows this down. Such accounts can also flood the blog with posts, including prompt injections aimed at the RAG.
  - Add `emailVerified` to the JWT (`src/modules/auth/tokens.ts`).
  - A `requireVerifiedEmail` middleware on the model routes (`src/modules/ai/ai.routes.ts`) and on post writes (`src/modules/posts/posts.routes.ts`).
  - Issue a new access token after the email is verified (or have the client refresh).
  - Done as reduced access instead of a block: the JWT carries `ev`; an unverified account gets 3 AI requests a day (and all of them together 30), 3 posts a day and no pictures (`src/modules/auth/access.ts`).
- [x] **`GET /api/ai/search` has no rate limit** (`src/modules/ai/ai.routes.ts:21`). Every request runs an embedding on the CPU plus a vector search over `limit*4` chunks. On a t4g with `cpu_credits = "standard"` this is a cheap DoS of the whole site. Add `createRateLimit`, as on the other routes.
- [x] **Security headers in Caddy** (`client/Caddyfile`). Only `nosniff` and `Referrer-Policy` are set. Add:
  - `Strict-Transport-Security` (HSTS);
  - a `Content-Security-Policy` for the SPA;
  - `frame-ancestors 'none'` / `X-Frame-Options: DENY`;
  - `Permissions-Policy`.
- [x] **Bug: a long Cyrillic post cannot be saved.** `express.json()` in `src/app.ts` uses the default 100 KB limit, while the schema allows 100,000 characters (Cyrillic takes 2 bytes per character). A post over about 50,000 characters without a picture gets a 413; with a picture (multipart) it is saved. Fix: `express.json({ limit: '512kb' })`.

## Stage 2. Security and reliability

- [x] **Uploads: re-encode pictures with `sharp`.** The type is checked against the client's `mimetype`, not the file's magic bytes. EXIF and GPS data are not stripped, and the photos are served publicly. Re-encoding fixes both and shrinks the pictures too (`src/modules/posts/files.service.ts`).
- [x] **Move RAG indexing out of the request.** `posts.service.ts` awaits `indexSafely`: a 100,000-character post means more than 100 CPU embeddings before the response. Use a background queue, or at least fire-and-forget.
- [x] **Refresh token reuse detection.** Keep a token family (`familyId`): when an already used token is presented, revoke the whole family.
- [x] **Read the role from the database for `/api/admin`** instead of trusting the JWT: a demoted admin currently keeps access for up to 15 minutes.
- [x] **Limit login attempts per account**, not only per IP: protects against password guessing from many addresses.
- [x] **Move the rate limits and the mail cap out of process memory** into Mongo, Postgres or Redis: they reset on every deploy.
- [x] **Running the tests on Node 20 reports 0 tests and a green result.** Add `engine-strict=true` to `.npmrc`, or an explicit glob in the `test` script (`node --test 'tests/**/*.test.ts'`).

## Stage 3. Architecture and code quality

- [x] **Add `createdAt` and `updatedAt` to posts** (`timestamps: true` in `post.model.ts`) and drop the date-from-ObjectId workaround in the admin stats. Existing posts need `npm run posts:backfill-dates` once.
- [x] **Switch to `PUT /api/posts/:id`** instead of `PUT /api/posts` with `_id` in the body (update the client and `docs/ai/API_CONTRACT.md`).
- [x] **Filter the RAG by `authorId`**, not by the display name (`vectorStore.ts`, `tools.ts`, the Atlas index). In production it needs `npm run ai:create-index` (updates the index) and `npm run ai:reindex`.
- [x] **AI controller: handle errors through the shared `errorHandler`** (throw `HttpError`/`UpstreamError`) instead of its own `handleError`.
- [x] **`/api/health` should check Postgres too**, not only Mongo. The Docker healthcheck uses `/api/health/live` (no query), so Neon can suspend.
- [ ] *(To discuss.)* **Two databases without referential integrity**: posts point at `authorId` as a string, and the author's name is copied into the post. Before account deletion or name changes, decide how to keep the data in sync. A longer-term option: everything in Postgres, vectors in pgvector.
- [ ] *(To discuss.)* **Zero-downtime deploys with rollback**: a single EC2 instance, every deploy causes a short outage. At minimum, roll back to the previous image tag in `deploy.sh`.

## Stage 4. New features

### Account
- [ ] Change password and email.
- [ ] Delete account (a GDPR requirement), with a decision on what happens to the posts.
- [ ] Author profile with their posts, avatar.

### Posts
- [ ] Markdown with code highlighting (with HTML sanitizing).
- [ ] Drafts.
- [ ] Created and edited dates in the UI.
- [ ] Readable URLs (slugs), reading time.

### SEO
- [ ] Prerendering or SSR for `/posts/:id`: the SPA has no SSR and no OG tags, so posts are invisible to search engines and links have no previews.
- [ ] OG and Twitter tags, `sitemap.xml`, RSS.

### Engagement
- [ ] Comments with moderation.
- [ ] Likes and bookmarks.
- [ ] Following an author.

### Search and AI
- [ ] Hybrid search: full-text (Atlas Search) plus semantic, results merged with RRF.
- [ ] Cache the summary and tags on the post (cleared on edit): today every click is a paid model call.
- [ ] "Related posts" from the existing embeddings, with no model call.
- [ ] 👍/👎 feedback on agent answers, to measure quality.

### Admin
- [ ] Block and delete users.
- [ ] Post moderation.
- [ ] Audit log of admin actions.

### Operations
- [ ] Structured (JSON) logs with a request id.
- [ ] Metrics and tracing (OpenTelemetry).
- [ ] Playwright E2E tests (CI only builds the client today).
- [ ] Dependabot or Renovate.
- [ ] Database backups and restore drills.

# Improvement plan

From a review of the project (security, stack, logic) on 2026-12-16, revised on 2026-12-17. At the
time of the review `npm test` passed 110/110, `typecheck` had no errors and `npm audit --omit=dev`
found no vulnerabilities.

Marks used below:

- `[x]` done and in the repository.
- `[x] in code` the code or the Terraform exists, but whether it is switched on in the AWS account
  is a separate check, listed next to it.
- `[ ]` not started.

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
- [x] **Move RAG indexing out of the request.** `posts.service.ts` awaited `indexSafely`: a 100,000-character post means more than 100 CPU embeddings before the response.
  - [x] **The queue is durable** (`src/modules/posts/indexJobStore.ts`, `indexQueue.ts`). It was in process memory, so a stop between the post write and the indexing left the RAG holding the old content. Now the job is written to MongoDB *before* the response, one job per post (repeated edits collapse into one run), every job replaces the post's chunks so re-running it is safe, failures are retried with a growing delay, and jobs left by a process that died are picked up at start-up.
- [x] **Refresh token reuse detection.** Keep a token family (`familyId`): when an already used token is presented, revoke the whole family.
- [x] **Read the role from the database for `/api/admin`** instead of trusting the JWT: a demoted admin currently keeps access for up to 15 minutes.
- [x] **Limit login attempts per account**, not only per IP: protects against password guessing from many addresses.
- [x] **Move the rate limits and the mail cap out of process memory** into Mongo, Postgres or Redis: they reset on every deploy.
- [x] **The tests could not run on Windows at all**: `MIGRATIONS_DIR` used `URL.pathname`, which gives `/C:/…` there, so every PGlite suite failed with "Can't find meta/_journal.json". CI runs on Linux, where that path is valid, so it was green throughout (`src/modules/auth/db/client.ts`).
- [x] **Running the tests on Node 20 reports 0 tests and a green result.** Add `engine-strict=true` to `.npmrc`, or an explicit glob in the `test` script (`node --test 'tests/**/*.test.ts'`).

## Stage 3. Architecture and code quality

- [x] **Add `createdAt` and `updatedAt` to posts** (`timestamps: true` in `post.model.ts`) and drop the date-from-ObjectId workaround in the admin stats. Existing posts need `npm run posts:backfill-dates` once.
- [x] **Switch to `PUT /api/posts/:id`** instead of `PUT /api/posts` with `_id` in the body (update the client and `docs/ai/API_CONTRACT.md`).
- [x] **Filter the RAG by `authorId`**, not by the display name (`vectorStore.ts`, `tools.ts`, the Atlas index). In production it needs `npm run ai:create-index` (updates the index) and `npm run ai:reindex`.
- [x] **AI controller: handle errors through the shared `errorHandler`** (throw `HttpError`/`UpstreamError`) instead of its own `handleError`.
- [x] **`/api/health` should check Postgres too**, not only Mongo. The Docker healthcheck uses `/api/health/live` (no query), so Neon can suspend.
- [x] **Two databases without referential integrity**: posts point at `authorId` as a string, and the author's name is copied into the post. The rules are decided and written down in **`docs/DATA_OWNERSHIP.md`**: an account deletion anonymizes the posts and erases the private data, a name change updates the copies and queues a reindex, and an orphan sweep repairs a crash in the middle. The deletion rules are now built ("Delete account" below); the name-change rule and the orphan sweep are not. A longer-term option, not needed for this: everything in Postgres, vectors in pgvector.
- [x] **Roll back on a failed deploy** (`deploy/deploy.sh`). The script now records the tag that last passed the health check in `/opt/app/deployed_tag` and restores it when a new tag does not come up; the workflow still fails. `docs/RUNBOOK_DEPLOY.md` has the manual path and the rule that migrations must stay readable by the previous image.
  - [ ] Zero-downtime deploys are still out of scope: one EC2 instance, so every deploy is a few seconds of downtime. It needs a second instance or a load balancer.

## Stage 4. New features

Ordered for a public blog: a post has to be readable, shareable and findable before it is worth
discussing. SEO and Markdown therefore come before comments and likes.

### Posts
- [ ] **Markdown with code highlighting** (with HTML sanitizing). Today a post is plain text in a
      `<div>`, which is the biggest gap between this and a real blog.
- [ ] Created and edited dates in the UI (the fields exist since Stage 3).
- [ ] Readable URLs (slugs), reading time.
- [ ] Drafts.

### SEO and sharing
- [ ] **OG and Twitter tags, `sitemap.xml`, RSS.** Without them a shared link shows no title,
      no description and no picture.
- [ ] **Prerendering or SSR for `/posts/:id`**: the SPA has no SSR, so posts are invisible to
      search engines. Prerendering the post pages at the edge (or a small server-rendered route in
      front of the SPA) is enough; a full SSR rewrite is not.

### Account
- [ ] Change password and email. (`/account` is the page they belong on.)
- [x] **Delete account** (a GDPR requirement), built on the rules in `docs/DATA_OWNERSHIP.md`.
      Two steps, because a mailed link is the second factor and because mail providers open links
      on their own: `POST /api/auth/request-account-deletion` mails a 15-minute link, and the page
      it opens POSTs the token to `POST /api/auth/confirm-account-deletion`. The job erases the
      chats and the agent's memory, anonymizes the posts and queues their reindex, then deletes the
      PostgreSQL row last, so an interrupted run is finished by pressing the button again.
- [ ] Author profile with their posts, avatar. (Needs the name-change rule from the same document.)
- [ ] `npm run posts:check-authors`: the orphan sweep from `docs/DATA_OWNERSHIP.md`.

### Search and AI
- [ ] Cache the summary and tags on the post (cleared on edit): today every click is a paid model call.
- [ ] "Related posts" from the existing embeddings, with no model call.
- [ ] Hybrid search: full-text (Atlas Search) plus semantic, results merged with RRF.
- [ ] 👍/👎 feedback on agent answers, to measure quality.

### Engagement
- [ ] Comments with moderation.
- [ ] Likes and bookmarks.
- [ ] Following an author.

### Admin
- [ ] Block and delete users.
- [ ] Post moderation.
- [ ] Audit log of admin actions.

### Operations
- [x] **Playwright E2E tests** (`e2e/`, the `e2e` job in `.github/workflows/ci.yml`): sign-up and
      login, writing a post, another account's permissions, and a saved chat. The AI endpoints are
      stubbed in the browser, so CI spends no quota and does not depend on a model.
- [x] **Dependabot** (`.github/dependabot.yml`): npm and GitHub Actions, grouped, into `develop`,
      with `@types/node` majors held back.
- [x] in code **CloudWatch alarms and e-mail alerts** (`infra/alarms.tf`): instance system and
      status checks, and an SNS topic whose address comes from `/posts-ai/alerts/email`.
  - [ ] Verify in the AWS account that the alarms are in `OK` (not `INSUFFICIENT_DATA`) and that
        the SNS subscription was confirmed - AWS sends a confirmation mail and sends nothing until
        its link is clicked. `aws cloudwatch describe-alarms --query 'MetricAlarms[].[AlarmName,StateValue]'`
        and `aws sns list-subscriptions-by-topic --topic-arn ...`.
  - [ ] Add an alarm for the application itself, not only the instance: a `/api/health` canary, or
        a metric filter on the log group for repeated 5xx.
- [ ] Structured (JSON) logs with a request id.
- [ ] Metrics and tracing (OpenTelemetry).
- [ ] Database backups and restore drills.

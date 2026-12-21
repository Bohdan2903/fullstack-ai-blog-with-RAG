# Posts: a full-stack blog with an AI agent

[![CI](https://github.com/Bohdan2903/fullstack-ai-blog-with-RAG/actions/workflows/ci.yml/badge.svg)](https://github.com/Bohdan2903/fullstack-ai-blog-with-RAG/actions/workflows/ci.yml)
[![Deploy](https://github.com/Bohdan2903/fullstack-ai-blog-with-RAG/actions/workflows/deploy.yml/badge.svg)](https://github.com/Bohdan2903/fullstack-ai-blog-with-RAG/actions/workflows/deploy.yml)

**Live demo: https://bohdan29-blog.duckdns.org** (AWS EC2, deployed by GitHub Actions)

A full-stack blog: a **TypeScript** REST API (**Node.js 22**, **Express 5**, **MongoDB Atlas**, **PostgreSQL** for users) with a **React** client, extended into a small AI engineering project and deployed to **AWS** by **GitHub Actions**. Readers browse posts by tag and page; signed-in users write their own posts, and an **"Ask the blog"** agent answers questions about the posts with numbered citations.

<p>
  <img src="docs/screenshots/posts.png" alt="The posts list with tag filters" width="49%">
  <img src="docs/screenshots/ask.png" alt="Ask the blog: an answer with numbered citations and saved chats" width="49%">
</p>

<details>
<summary>More screens: a post, the dark theme, sign-in with Google, the admin page, mobile</summary>

| | |
|---|---|
| ![A post with its picture and tags](docs/screenshots/post.png) | ![The posts list in the dark theme](docs/screenshots/posts-dark.png) |
| ![Log in, with Google sign-in](docs/screenshots/login.png) | ![The admin page: users, posts, chats and AI usage](docs/screenshots/admin.png) |
| ![The posts list on a phone](docs/screenshots/posts-mobile.png) | |

</details>

The screens are rendered by `npm run docs:screens` (`scripts/readme-screens.ts`): the real React client with every `/api` call answered inside the browser, from the demo posts in `docs/demo/posts.json`, a scripted chat answer and demo admin numbers. No server, model or mailbox is involved, so they can be redone after any UI change.

## Stack

| Layer | Technologies |
|---|---|
| Backend | Node.js 22 (runs TypeScript directly, no build step) · Express 5 · Mongoose · MongoDB Atlas · zod |
| Auth | PostgreSQL (Neon) · Drizzle ORM and migrations · JWT (jose) · bcrypt · Google sign-in (OpenID Connect, PKCE) · mail via nodemailer (Gmail SMTP) · httpOnly refresh cookie · PGlite for tests and local runs |
| AI | LangGraph.js · LangChain.js · Vercel AI SDK 7 · Claude Opus 5.5 or Gemini (`LLM_PROVIDER`) · local embeddings with Transformers.js · Atlas Vector Search |
| Frontend | React 19 · TypeScript · Vite · Tailwind CSS v4 · React Router · AI SDK `useChat` · light and dark theme |
| Quality | TypeScript 7 (`strict`) · `node:test` offline tests · Playwright browser tests · offline RAG eval (hit rate at k, MRR) · CodeQL · Dependabot |
| DevOps | Docker (multi-stage, arm64) · Caddy (HTTPS, security headers) · GitHub Actions CI/CD · Terraform · AWS EC2, ECR, S3, IAM (OIDC), SSM Parameter Store, CloudWatch alarms |

## What's done

**Users and roles**
- Sign-up, login, logout; roles `user` and `admin` (`npm run auth:make-admin -- <email>`)
- Email verification and password reset by mail: single-use links (only a hash stored), the same answer for unknown emails, one mail a minute per user
- Sign in with Google (OpenID Connect: authorization code with PKCE, `state`, `nonce`, ID token checked against Google's keys); links to an existing account only through a verified email
- Short-lived JWT access token (15 min, memory only in the browser) and a rotating refresh token in an httpOnly, `SameSite=Strict` cookie, stored hashed in PostgreSQL; a copied token used again revokes that whole login (token families)
- Passwords hashed with bcrypt; the same `401` and the same work for a wrong password and an unknown email; per-IP rate limits on register, login and refresh, and a per-account limit on login attempts from any IPs
- An account with an unconfirmed email works with limits instead of being blocked: 3 AI requests a day (and 30 for all such accounts together), 3 posts a day, no pictures. Confirming the email lifts them at once
- Account deletion in two steps: a request mails a 15-minute link, and the page it opens confirms with a `POST` (a mail scanner opening the link deletes nothing). Chats and agent memory go, posts stay as "Deleted user" and are re-indexed, the PostgreSQL row goes last; every step is safe to repeat (`docs/DATA_OWNERSHIP.md`)
- Request bodies validated with zod: `400` with a message per field
- A user edits and deletes only their own posts; an admin any post. Posts from before logins are admin-only. The admin role is checked against the database on every admin request, so taking it away works at once
- Admin page (`/admin`, admins only): users, posts, chats and AI usage at a glance (today against the daily limit, the last 7 days, top users), and a searchable user list where an admin gives or takes the admin role, after confirming it in a dialog

**Blog**
- Posts CRUD with image upload (decoded and re-encoded with sharp: real images only, no EXIF/GPS, at most 2000 px; stored on the local disk in development and in a private S3 bucket in production, streamed by the API at the same URL)
- Tags (up to 5 per post, filter by tag, tag counts), pagination (`?page=&limit=&tag=`), `createdAt` and `updatedAt` on every post
- React UI (Tailwind v4): an editorial reading list with "Show more", tag filter bar, page numbers, post form, AI summary and suggested tags; a light and a dark theme (system, light or dark, applied before the first paint); works on a phone

**AI**
- **RAG**: every post is split into chunks, embedded locally and stored in Atlas Vector Search; the index follows every create, update and delete through a durable queue in MongoDB (a job is stored before the write returns, retried with backoff, and safe to replay)
- **Agent** (LangGraph): rewrite the question → retrieve → grade → answer with citations, or use tools (posts by author, list, get post), or say the blog has no answer; memory per thread. Authors are matched by their user id, not by display name
- **Streaming chat** in the AI SDK UI message format, with saved chats in a sidebar; each user sees only their own chats
- **Voice messages** (Gemini): record a question with the microphone; the model hears the recording once, writes the transcript and the search query in the same call, and the agent answers the transcript. The chat shows what was heard; no audio is stored
- **Spending guards** on the routes that call a model: login required, kill switch (`AI_ENABLED`), daily limits per user and for the app counted in MongoDB, cooldown after a provider `429`, per-IP rate limit, token cap

**Engineering**
- Feature modules (`src/modules/<feature>/`: routes → controller → service), shared HTTP errors and storage; errors from every module go through one error handler
- The whole codebase in TypeScript (API, scripts, tests, client), type-checked in CI
- Offline tests (no external database, no LLM calls; auth runs on an in-memory PostgreSQL with the real migrations), Playwright browser tests of the main paths, and an offline RAG eval
- Docker images, CI on every PR (typecheck, tests, client build, browser tests, container smoke test), CD to EC2 on every merge to `master` with a rollback to the last healthy version, infrastructure as code in Terraform, secrets in SSM (never in the images)
- Security: CSP, HSTS and the other headers from Caddy; rate limits whose counters live in MongoDB, so a deploy does not reset them; CodeQL on every PR; Dependabot updates into `develop`; a security policy in `SECURITY.md`

LLM: Claude (`claude-opus-5-5`, default) or Google Gemini (`gemini-flash-lite-latest`, free tier; the live demo uses it). Embeddings run locally (`Xenova/all-MiniLM-L6-v2`), so indexing and search need no API key.

## Architecture

```mermaid
flowchart LR
  C[React client / useChat] -->|/api/auth| AU[auth]
  AU --> PG[(PostgreSQL: users, refresh tokens, mail tokens)]
  AU -->|verify, reset, delete links| SMTP[Gmail SMTP]
  AU <-->|OpenID Connect, PKCE| GO[Google]
  C -->|/api/admin| AD[admin] --> PG
  C -->|/api/posts| PS[posts]
  PS --> M[(MongoDB: posts)]
  PS -->|pictures, re-encoded by sharp| FS[(local disk or private S3)]
  PS -->|job stored before the response| Q[(index_jobs queue)] --> IX[indexer]
  IX --> EM[local embeddings MiniLM 384d] --> VS[(post_chunks Atlas Vector Search)]
  C -->|/api/ai/chat SSE| AS[ai] --> G[LangGraph agent]
  G -->|rewrite, retrieve, grade| VS
  G -->|answer + ToolNode| LLM[LLM: Claude or Gemini]
  G -->|tools: get_post, posts_by_author, list_posts, search_posts| M
  G <-->|memory per threadId| CK[(MongoDB checkpoints)]
  AS -->|transcript per turn| TH[(chat_threads: saved chats)]
  AS -->|daily counters| US[(ai_usage)]
  G -->|stream.ts: UI message chunks| C
```

Users live in PostgreSQL; posts, vectors, chats and counters in MongoDB, which refer to a user by id. Who owns which data, and what happens to it when an account is deleted: `docs/DATA_OWNERSHIP.md`.

Agent graph:

```mermaid
flowchart TD
  S([START]) --> RW[rewrite, follow-ups only] --> RT[retrieve] --> GR[grade]
  GR -->|relevant| AG[agent]
  GR -->|needsTools: author, list of posts| AG
  GR -->|neither| NF[not_found, no model call]
  AG -->|tool calls, steps < AI_MAX_STEPS| TN[tools] --> AG
  AG -->|final answer| E([END])
  NF --> E
```

## How it works

### 1. RAG pipeline: posts become searchable knowledge

| Step | What happens | Code |
|---|---|---|
| Chunking | Each post's content is split with `RecursiveCharacterTextSplitter`: 800 characters, overlap 100, so a fact on a chunk border is not lost. The title is prepended to every chunk before embedding, so short posts still match on their topic | `src/modules/ai/rag/chunking.ts` |
| Embeddings | Every chunk becomes a 384-number vector with `Xenova/all-MiniLM-L6-v2`, run locally through Transformers.js: no API key, no cost, works offline in tests | `src/modules/ai/rag/embeddings.ts` |
| Vector store | Chunks with their vectors and `postId`, `authorId`, `title`, `author` go to the `post_chunks` collection. **MongoDB Atlas Vector Search** keeps an ANN index on the `embedding` field (cosine similarity, 384 dimensions) with `postId` and `authorId` as filter fields (the id, since a display name can change or be shared) | `src/modules/ai/rag/vectorStore.ts`, `scripts/create-index.ts` |
| Index sync | `PostService` stores an indexing job in the `index_jobs` collection before it answers a create, update or delete, so a restart cannot lose it. The job id is the post id (repeated edits collapse into one run), every run replaces the post's chunks (a replay changes nothing), failures retry with a growing delay, and jobs left running by a stopped process are picked up at start. A failure never fails the CRUD response; `npm run ai:reindex` repairs drift | `src/modules/posts/indexQueue.ts`, `src/modules/posts/indexJobStore.ts`, `src/modules/ai/rag/indexer.ts` |
| Retrieval | The question is embedded the same way and sent as a `$vectorSearch` aggregation stage (top k by meaning, not by keywords). Chunks are grouped so each post appears once, with its best score | `src/modules/ai/rag/retriever.ts` |

Why semantic search: "zero results without an error" finds a post that says "the index dimensions do not match the model", though the two share no keywords. `GET /api/ai/search` exposes this step alone, without an LLM.

### 2. Agent workflow (LangGraph.js)

The agent is an explicit `StateGraph`, not one big prompt, so every branch is visible in the UI and testable offline.

1. **rewrite**: on a follow-up ("and what chunk size?") the model turns the message plus the thread history into a standalone search query (structured output, low effort). The first message of a thread is searched as is, without a model call.
2. **retrieve**: vector search, top `RAG_TOP_K` posts.
3. **grade**: the model returns two booleans with structured output: `relevant` (the excerpts answer the question) and `needsTools` (they do not, but the tools can: posts by an author, a list of posts, a post by title).
4. **agent**: answers with the excerpts in the system prompt and four tools bound (`search_posts`, `get_post`, `posts_by_author`, `list_posts`). It may loop through `ToolNode` up to `AI_MAX_STEPS`; at the limit the tools stay defined with `tool_choice: "none"`, so it must write an answer from what it has.
5. **not_found**: a fixed honest answer with no model call, so the agent cannot invent one.

Answers cite sources as `[n]`. Citations to posts the agent never read are removed, also while the answer streams.

### 3. Streaming, memory and saved chats

- `src/modules/ai/agent/stream.ts` turns the LangGraph stream into the Vercel AI SDK UI message stream (SSE): graph steps (`data-step`), answer text, tool calls with their input and output, and the sources. The React page reads it with `useChat`.
- **Agent memory**: LangGraph's `MongoDBSaver` checkpointer stores the full message history per `threadId` (collections `checkpoints`, `checkpoint_writes`), including thinking blocks and tool calls that the model needs to continue.
- **Voice messages**: the browser records with `MediaRecorder` (WebM/Opus, or MP4 in Safari, 32 kbit/s, up to a minute) and sends the file as a data URL part of the message. `src/modules/ai/voice.ts` checks the format by its first bytes and the size; `transcribeVoice` (`agent/actions.ts`) sends the audio to Gemini once and gets back the transcript and a standalone search query, so the graph's rewrite step makes no call of its own. Only the transcript and the duration are saved.
- **Saved chats**: after each finished turn the question, the answer and its sources are written to `chat_threads`. This transcript is a stable read model for the UI: the sidebar lists chats, `/ask/:threadId` reloads one, and deleting a chat removes the transcript and the agent memory together.

### 4. AI engineering techniques used

| Technique | Where |
|---|---|
| Retrieval-augmented generation with grounded citations | `src/modules/ai/rag/retriever.ts`, `src/modules/ai/agent/graph.ts`, `src/modules/ai/agent/prompts.ts` |
| Query rewriting for follow-ups | `rewrite` node |
| Relevance grading and routing (answer, tools, not found) | `grade` node |
| Tool calling in a capped loop | `src/modules/ai/agent/tools.ts`, `ToolNode`, `AI_MAX_STEPS` |
| Structured output with JSON Schema (Zod) | grade, rewrite (`withStructuredOutput(..., { method: "jsonSchema" })`), summary and tags (`Output.object`) |
| Conversation memory per thread | `MongoDBSaver` |
| Token streaming in a standard UI protocol | `@ai-sdk/langchain` `toUIMessageStream`, `useChat` |
| Prompt-injection defence: post text is data, never instructions | `src/modules/ai/agent/prompts.ts`, demo post 6 |
| Provider abstraction: Claude or Gemini by one env var | `src/modules/ai/agent/models.ts`, `src/modules/ai/agent/languageModel.ts` |
| Provider errors mapped to `429`/`503`/`502`; raw upstream text only logged | `src/modules/ai/errors.ts` |
| Cost bounds: step cap, top k, max tokens, one retry on Gemini | `src/modules/ai/config.ts`, `src/modules/ai/agent/models.ts` |
| Retrieval evaluation: hit rate at k, MRR, optional LLM-as-judge | `scripts/eval-rag.ts` |
| Offline tests through dependency injection (fake models, in-memory stores) | `src/modules/ai/container.ts`, `tests/fakes.ts` |
| Contract tests on the raw request bodies sent to Claude and Gemini | `tests/providers.test.ts` |

Full design: `docs/ai/ARCHITECTURE.md`. Requirements and acceptance criteria: `docs/ai/REQUIREMENTS.md`. HTTP contract: `docs/ai/API_CONTRACT.md`.

## Project structure

```
src/
  index.ts                  # entry: connects to MongoDB and starts the server
  app.ts                    # Express app (createApp), used by index.ts and tests; /api/health
  routes.ts                 # /api router: one sub-router per module (auth, posts, ai)
  config/paths.ts           # project root and the uploads folder, independent of the cwd
  shared/
    http/                   # HttpError, the JSON error handler / 404, zod body validation,
                            # rate limits (express-rate-limit) on counters in MongoDB (counterStore)
    storage/                # FileStorage interface: LocalDiskStorage, S3Storage (FILE_STORAGE=s3)
    mail/                   # Mailer interface: SMTP (nodemailer), console, memory
  modules/
    auth/                   # auth.routes, controller, service, middleware (requireAuth, requireRole),
                            # tokens (JWT), passwords (bcrypt), schemas (zod), access (limits for
                            # unconfirmed accounts), accountMail.service (verify, reset),
                            # accountDeletion.service, google + googleAuth.service
      db/                   # Drizzle schema, PostgreSQL / PGlite client, SQL migrations
    admin/                  # admin.routes (requireAuth + requireRole), stats and user roles
    posts/                  # posts.routes, posts.controller, posts.service, post.model (Mongoose),
                            # files.service (picture validation and naming, uses FileStorage),
                            # indexQueue + indexJobStore (durable RAG indexing jobs)
    ai/                     # ai.routes, ai.controller, ai.service, rateLimit, config, errors,
                            # container (dependency injection)
      rag/                  # chunking, embeddings, vectorStore, indexer, retriever
      agent/                # LangGraph graph, tools, prompts, models (LangChain),
                            # languageModel (AI SDK), stream (UI message stream), actions
      repos/                # postsRepo (posts for the agent's tools), threadsRepo (saved chats)
scripts/              # create-index, reindex, eval-rag, make-admin, backfill-post-dates,
                      # env-push / env-sync (production secrets), readme-screens
eval/                 # rag-cases.json, fixtures/posts.json, results/ (git-ignored)
client/               # React + Vite + Tailwind UI (separate package): posts, "Ask the blog", admin;
                      # public/ holds the favicon, app icons and web manifest
tests/                # offline node:test suites and fakes
e2e/                  # Playwright specs and the in-browser AI stub
static/               # uploaded images (local disk storage, git-ignored)
docs/                 # design (ai/), data ownership, deploy runbook, agent guides, screenshots
Dockerfile            # API image (model baked in, non-root, healthcheck)
client/Dockerfile     # web image: Vite build served by Caddy (client/Caddyfile: /api proxy, headers)
docker-compose.yml    # api + web + postgres on http://localhost:8080
.github/              # workflows (ci.yml, deploy.yml), dependabot.yml
infra/                # Terraform: EC2, ECR, S3, IAM (GitHub OIDC), SSM parameters, logs, alarms
deploy/               # production compose file and the deploy script run on the server
```

## Getting started

Requires Node.js 22.18+ (`nvm use` picks the version from `.nvmrc`). Node runs the TypeScript files directly by stripping the types, so there is no build step; `npm run typecheck` checks the types (CI runs it too).

### TypeScript

The whole project is TypeScript: the API (`src/`), the scripts, the tests and the React client (`client/`).

- **No build step**: Node 22.18+ strips the types and runs `src/index.ts` as is, locally, in tests and in the Docker image. Only syntax Node can strip is allowed (`erasableSyntaxOnly`: no enums, namespaces or constructor parameter properties), and imports name the real file (`./app.ts`).
- **Type checking**: `tsc --noEmit` (TypeScript 7) with `strict` and `noUncheckedIndexedAccess`, as a CI step before the tests. The client has its own `client/tsconfig.json`; `npm run build` there type-checks before Vite bundles, so a type error fails CI and the web image.
- **Shared shapes**: the AI module's domain types are in `src/modules/ai/types.ts`; the client's view of the REST responses is in `client/src/types.ts` (from `docs/ai/API_CONTRACT.md`).

```bash
npm install
cp .env.example .env     # set DB_URL, and an LLM key (see "Choosing the LLM" below)
npm run ai:create-index  # once: creates the Atlas vector index on post_chunks (takes a few minutes)
npm run ai:reindex       # once: indexes the posts that already exist
npm run dev              # starts the server on http://localhost:5050
```

The first indexing run downloads the MiniLM embedding model (about 25 MB) into the local cache.

> On macOS, port 5000 is taken by AirPlay Receiver, which is why the default port is 5050.

### Running with Docker

```bash
cp .env.example .env          # DB_URL must be reachable from a container (see below)
docker compose up --build     # http://localhost:8080
```

| Container | Image | What it does |
|---|---|---|
| `web` | `client/Dockerfile` | Builds the React app and serves it with Caddy. `/api/*` and uploaded pictures are proxied to `api`, the same routes the Vite dev server proxies. Set `SITE_ADDRESS` to a domain name and Caddy gets a Let's Encrypt certificate itself |
| `api` | `Dockerfile` | Express API on Node 22 (Debian slim: `onnxruntime-node` needs glibc). Runs as the non-root `node` user, the embedding model is downloaded at build time, `HEALTHCHECK` calls `/api/health/live`. Uploads go to the `uploads` volume |

- `DB_URL` pointing at `localhost` does not work inside a container: use Atlas (add your IP to its Network Access list) or `host.docker.internal`.
- The one-off scripts run in the same image: `docker compose run --rm api npm run ai:reindex`.

### CI

```mermaid
flowchart LR
  F[feature branch] -->|PR| DEV[develop] -->|PR| MA[master]
  DB[Dependabot, weekly] -->|PR| DEV
  subgraph CI[CI on every PR and push to master]
    T[typecheck + offline tests] --> E2E[Playwright]
    B[client build] --> E2E
    T --> DK[arm64 images + smoke test]
    B --> DK
  end
  CQ[CodeQL] -.->|alerts on the PR| DEV
  DEV -.-> CI
  MA --> CI -->|green on master| DEP[Deploy workflow]
  DEP -->|OIDC| AWS[ECR + SSM + EC2]
  DEP -->|unhealthy| RB[rollback to the last healthy tag]
```

`.github/workflows/ci.yml` runs on every pull request and push to `master`:

1. **API tests**: `npm ci`, `tsc` and the offline `node:test` suites on the Node version from `.nvmrc`.
2. **Client build**: `vite build`, the bundle is kept as the `client-dist` artifact.
3. **Browser tests**: Playwright drives Chromium through sign-up, writing a post, a second account's permissions and a saved chat, against the real API and a MongoDB service container. The AI endpoints are stubbed in the browser, so the job spends no quota and does not depend on a model. A failed run uploads `playwright-report`.
4. **Docker images + smoke test**: both images are built with Buildx (layer cache in GitHub Actions), then started against MongoDB and PostgreSQL containers. The job waits for `/api/health`, signs a user up, creates a post (which runs the embedding model inside the image), waits for the background indexing and checks that its chunks were written, and checks that Caddy serves the app, falls back to `index.html` for client routes and proxies `/api`.

The workflow token is read-only, and a new push to a pull request cancels its previous run. The Docker job runs on an arm64 runner, the same architecture as the server.

Repository checks around it:

- **Branches**: work goes feature branch → `develop` → `master` through pull requests; `master` accepts no direct pushes, and every merge to it deploys.
- **CodeQL** (GitHub's default setup) scans the TypeScript and the workflows on every PR and weekly.
- **Dependabot** (`.github/dependabot.yml`) opens weekly PRs into `develop` for both npm packages, the Actions and the Docker base images; minor and patch updates are grouped, majors come one by one, and `@types/node` majors wait for a Node upgrade. Security updates come as soon as an advisory appears.
- **`SECURITY.md`**: how to report a vulnerability privately.

### Deployment (AWS)

```mermaid
flowchart LR
  GH[push to master] --> CI[CI workflow]
  CI -->|green| D[Deploy workflow]
  D -->|OIDC, no stored keys| IAM[IAM role]
  D -->|arm64 images| ECR[(ECR)]
  D -->|SSM Run Command| EC2
  subgraph EC2[EC2 t4g.micro, Amazon Linux 2023]
    W[web: Caddy + React] --> A[api: Express]
  end
  ECR --> EC2
  SSM[(SSM Parameter Store)] -->|env, secrets| A
  A --> ATLAS[(MongoDB Atlas)]
  A --> NEON[(PostgreSQL Neon)]
  A -->|pictures, instance role| S3[(S3 private bucket)]
  A -->|mail| SMTP[Gmail SMTP]
  A -->|sign-in| GO[Google OAuth]
  EC2 -->|awslogs| CW[(CloudWatch Logs + alarms)]
  CW -->|SNS| MAIL[e-mail alerts]
```

- **Infrastructure as code** (`infra/`, Terraform, S3 state with native locking): EC2 with an Elastic IP, a security group with only 80/443 open (no SSH, shell via Session Manager), ECR repositories with lifecycle rules, IAM roles, SSM parameters and a CloudWatch log group.
- **No AWS keys in GitHub**: the deploy workflow gets short-lived credentials through OIDC. The IAM role trusts only this repository's `master` branch and may only push to the two ECR repositories and run a command on this one instance. The trust uses GitHub's immutable subject (owner and repository ids next to the names), so a re-created repository with the same name cannot deploy; after renaming the repository, update `github_repo` and `github_oidc_subject_prefix` in `infra/variables.tf` and run `terraform apply`.
- **Rollout**: after CI passes on `master`, `deploy.yml` builds arm64 images on a native arm runner, tags them with the commit SHA, pushes them to ECR, then runs `deploy/deploy.sh` on the instance through SSM. The script writes `api.env` from Parameter Store, pulls the images, starts them with `docker compose up --wait`, checks the application's own `/api/health` (both databases) and the workflow checks it again on the public URL.
- **Rollback**: the server remembers the last tag that passed the checks. If a new version does not come up healthy, the script pulls that tag from ECR again and starts it, and the workflow still fails, so the broken version is visible. The rollback covers the application only: a migration must stay readable by the previous image. The manual path and the limits: `docs/RUNBOOK_DEPLOY.md`.
- **Secrets** (`DB_URL`, `GEMINI_API_KEY`, `DATABASE_URL`, `JWT_SECRET`, and the optional mail and Google keys) are SecureString parameters (plain String for the non-secret ones such as `SMTP_USER`). Terraform creates placeholders only, so the values never reach the state.
- **HTTPS**: the domain (`domain` in `infra/variables.tf`, a free DuckDNS subdomain) points at the Elastic IP, and Caddy gets and renews a Let's Encrypt certificate itself.
- **Security headers** from Caddy on every response: a strict Content-Security-Policy (only the site's own scripts and styles, no inline code), HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`. Uploaded pictures are served with `Content-Security-Policy: sandbox`.
- **Cost guard**: a monthly AWS Budget with e-mail alerts; t4g.micro with `standard` CPU credits, so a CPU spike is throttled, not billed.
- **E-mail alerts** (`infra/alarms.tf`): CloudWatch alarms to an SNS topic. The instance's status checks (AWS-side failure: automatic recovery; OS not answering: reboot), CPU above 80% for 15 minutes, 5+ API errors in 5 minutes and 3+ API starts in 15 minutes (a crash loop), the last two counted from the container logs. The address is kept out of the repository: `aws ssm put-parameter --type String --name /posts-ai/alerts/email --value '<address>'`, then `terraform apply`, then confirm the subscription mail from AWS.

First-time setup:

```bash
export AWS_PROFILE=pet
infra/bootstrap-state.sh                       # once: S3 bucket for the Terraform state
cd infra && terraform init && terraform apply  # ~29 resources; secrets start as CHANGE_ME
cd .. && cp .env.example .env.prod             # fill in the production secrets (git- and docker-ignored)
npm run env:push -- --no-deploy                # .env.prod -> GitHub secrets (needs: brew install gh && gh auth login)
# add the public_ip output to MongoDB Atlas > Network Access, then push to master
```

Production secrets live as GitHub secrets, and every Deploy run copies them into SSM `/posts-ai/env/*` before rolling out (`scripts/env-sync.ts`; the log shows names only). To change one later, edit `.env.prod` and run `npm run env:push`: it sets the secrets and starts the Deploy workflow (or set a secret in the GitHub UI and run Deploy by hand). Only these keys travel that way (`scripts/lib/prodEnv.ts`): `DB_URL`, `GEMINI_API_KEY`, `DATABASE_URL` (Neon, the direct address), `JWT_SECRET` (`openssl rand -base64 48`), `ANTHROPIC_API_KEY`, and optional mail (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`) and Google sign-in (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`); without them those features are off. Everything else in `.env.prod` is listed and ignored: settings (AI limits, model, storage, `APP_URL`) are Terraform's (`app_settings` in `infra/variables.tf`). Empty values change nothing and nothing is deleted: remove a value with `gh secret delete NAME` and `aws ssm delete-parameter --name /posts-ai/env/NAME`. Template placeholders (`<user>`, `CHANGE_ME`), a short `JWT_SECRET` and Neon's pooled address are refused before anything is sent.

With `aws login` credentials, Terraform may need them exported first: `eval "$(aws configure export-credentials --format env)"`.

Moving the pictures from the server's disk to S3 (once, through a Session Manager shell on the instance): `terraform apply` creates the bucket and sets `FILE_STORAGE=s3`, then copy the `uploads` volume before and again after the deploy that switches to S3 (`sync` copies only what is missing):

```bash
docker volume inspect posts-ai_uploads --format '{{ .Mountpoint }}'   # usually /var/lib/docker/volumes/posts-ai_uploads/_data
sudo aws s3 sync /var/lib/docker/volumes/posts-ai_uploads/_data s3://$(aws ssm get-parameter --name /posts-ai/env/S3_BUCKET --query Parameter.Value --output text)/ --exclude .gitkeep
```

The volume stays in the compose file as the way back: unset `FILE_STORAGE` and redeploy.

### Choosing the LLM

The agent and the one-shot actions run on the provider set by `LLM_PROVIDER`. Only `src/modules/ai/agent/models.ts` (LangChain) and `src/modules/ai/agent/languageModel.ts` (AI SDK) know about providers; the graph, RAG, streaming and client are provider-agnostic.

| Provider | `.env` | Cost | Notes |
|---|---|---|---|
| Claude | `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=...` | paid | Default. Opus 5.5 rules (no sampling params, effort instead of a thinking budget) are covered by `tests/providers.test.ts` |
| Gemini | `LLM_PROVIDER=gemini`, `GEMINI_API_KEY=...` | free tier with rate limits | Key at [Google AI Studio](https://aistudio.google.com/apikey). Covered by `tests/providers.test.ts`. On the free tier Google may use prompts to improve its products, so do not send private data |

Run `npm run ai:eval -- --llm` with each provider to compare answer quality on the same cases (it spends API quota).

### Environment variables

| Name | Required | Default | Purpose |
|---|---|---|---|
| `DB_URL` | yes | - | MongoDB connection string |
| `PORT` | no | `5050` | HTTP port |
| `DATABASE_URL` | in production | - | PostgreSQL for users and refresh tokens (Neon in production). Without it, outside production, an embedded PGlite in `PGLITE_DIR` (`.data/pglite`) is used. Migrations run on start |
| `JWT_SECRET` | in production | random per start | Access-token signing key, at least 32 characters |
| `BCRYPT_COST` | no | `12` | bcrypt work factor (4 to 15) |
| `REFRESH_TOKEN_DAYS` | no | `30` | Refresh token lifetime |
| `AUTH_RATE_LIMIT_PER_MINUTE` | no | `10` | Register and login per client IP per minute (refresh: six times that, since the client refreshes on every page load); `0` turns it off |
| `LOGIN_ATTEMPTS_PER_ACCOUNT` | no | `10` | Login attempts per email per 15 minutes from any IPs (the same answer whether the account exists); `0` turns it off |
| `APP_URL` | in production, for mail and Google | `http://localhost:5173` | The site's public origin: links in mails and the Google redirect URI. Terraform sets it in production |
| `SMTP_USER`, `SMTP_PASS` | no | - | Outgoing mail (Gmail: the address and an app password). Without them a dev server prints mails to the console and a production server has mail off |
| `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM` | no | `smtp.gmail.com`, `465`, `SMTP_USER` | Another SMTP server, or a sender name |
| `MAIL_DAILY_LIMIT` | no | `100` | Mails per UTC day for the whole app; over it, mails are skipped. Mails contain no user-written text, so sign-ups cannot turn them into spam |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | - | Google sign-in (OAuth client, redirect URI `<APP_URL>/api/auth/google/callback`). Without them the button is hidden |
| `TRUST_PROXY` | no | - | Express `trust proxy` behind a reverse proxy: a hop count (`1`), `true` or an address list. Without it the AI rate limit sees the proxy's IP, not the client's. `docker-compose.yml` sets `1` |
| `FILE_STORAGE` | no | local disk | `s3` stores pictures in `S3_BUCKET` (region `S3_REGION`) with the default AWS credentials (the EC2 instance role). Terraform sets all three in production. Do not set it locally |
| `LLM_PROVIDER` | no | `anthropic` | `anthropic` (Claude) or `gemini` |
| `ANTHROPIC_API_KEY` | with `anthropic` | - | Anthropic API key. Without the selected provider's key the AI routes return `503` |
| `ANTHROPIC_MODEL` | no | `claude-opus-5-5` | Claude model |
| `GEMINI_API_KEY` | with `gemini` | - | Google AI Studio key |
| `GEMINI_MODEL` | no | `gemini-flash-lite-latest` | Gemini model (an alias for the newest Flash-Lite model; it answered when the Flash model was overloaded on the free tier) |
| `AI_MAX_TOKENS` | no | `16000` | Max output tokens per model call (Claude's thinking counts toward it) |
| `AI_MAX_STEPS` | no | `4` | Max tool rounds in the agent |
| `AI_HISTORY_TURNS` | no | `10` | Earlier user turns of a chat sent to the model on each answer (cost cap; memory keeps them all) |
| `AI_RATE_LIMIT_PER_MINUTE` | no | `20` | Model-calling requests per minute per client IP; `0` turns it off |
| `AI_SEARCH_RATE_LIMIT_PER_MINUTE` | no | `30` | Searches per minute per client IP (each embeds the query on the CPU); `0` turns it off |
| `AI_ENABLED` | no | `true` | `false` pauses the model-calling routes (`503`) even with a key set; posts and search keep working |
| `AI_DAILY_LIMIT` | no | `200` | Model-calling requests per UTC day for the whole app, counted in MongoDB; over it `429` until midnight UTC. `0` turns it off |
| `AI_USER_DAILY_LIMIT` | no | `30` | Model-calling requests per UTC day for one user; `0` turns it off |
| `AI_UNVERIFIED_DAILY_LIMIT` | no | `3` | The same for an account with an unconfirmed email (admins excepted) |
| `AI_UNVERIFIED_POOL_DAILY_LIMIT` | no | `30` | All unconfirmed accounts together per UTC day, so throwaway sign-ups cannot use up the app-wide limit |
| `UNVERIFIED_POSTS_PER_DAY` | no | `3` | Posts per UTC day for an unconfirmed account; such accounts cannot add pictures |
| `AI_QUOTA_COOLDOWN_SECONDS` | no | `300` | After the provider answers `429`, how long the app answers `429` itself instead of calling it again |
| `RAG_TOP_K` | no | `4` | Posts retrieved per question |
| `AI_EMBEDDING_MODEL` | no | `Xenova/all-MiniLM-L6-v2` | Local embedding model (must produce 384 dimensions) |
| `AI_VECTOR_INDEX` | no | `post_chunks_vector_index` | Atlas vector search index name |
| `AI_CHUNK_SIZE` | no | `800` | Chunk size in characters |
| `AI_CHUNK_OVERLAP` | no | `100` | Chunk overlap in characters |

## npm scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the server with `node --watch` (restarts on file changes) |
| `npm start` | Start the server (`node src/index.ts`) |
| `npm run typecheck` | Type-check the project with `tsc --noEmit` |
| `npm test` | Offline tests (`node --test`): no network, no MongoDB, no API key (PostgreSQL runs in memory) |
| `npm run e2e` | Browser tests (Playwright): sign-up, writing a post, another user's permissions, a saved chat. Needs a local MongoDB; the AI endpoints are stubbed in the browser, so no quota is spent (`e2e/README.md`) |
| `npm run e2e:install` | Once: download the Chromium build Playwright drives |
| `npm run posts:backfill-dates` | Once: gives posts from before `createdAt`/`updatedAt` both dates from their ObjectId; only posts without `createdAt`, so it is safe to repeat. Writes to the database in `DB_URL` |
| `npm run db:generate` | Generate a SQL migration from `src/modules/auth/db/schema.ts` (drizzle-kit) |
| `npm run auth:make-admin -- <email>` | Give a registered user the admin role (`--revoke` takes it back) |
| `npm run ai:create-index` | Create the Atlas vector index and the `postId` index, wait until queryable |
| `npm run ai:reindex` | Delete all chunks and re-index every post (idempotent) |
| `npm run ai:eval` | Offline RAG eval: hit rate at k, MRR. No MongoDB, no LLM calls |
| `npm run ai:eval -- --llm` | Also runs the agent and an LLM judge on each case (spends API quota, opt-in) |
| `npm run ai:eval -- --live` | Same retrieval metrics against Atlas (manual) |
| `npm run client` | Vite dev server for `client/` (proxies `/api` to the server) |
| `npm run env:push` | `.env.prod` → GitHub secrets, then starts the Deploy workflow (`-- --dry-run` lists the keys only) |
| `npm run docs:screens` | Redo the README screenshots in `docs/screenshots/` (needs Google Chrome and the client on port 5174: `npm --prefix client run dev -- --host 127.0.0.1 --port 5174`; no server, model or mail) |
| `npm run client:icons` | Redraw the favicon, the app icons and `site.webmanifest` in `client/public` from the header's mark |

## API

Base URL: `/api`. Errors are `{ "message": "..." }`; invalid bodies are `400` with `errors: [{ field, message }]`.

Reading posts and semantic search are public. Writing posts and every route that calls a model need `Authorization: Bearer <accessToken>` (`401` without it; `403` for someone else's post).

### Auth

| Method | Endpoint | Description |
|---|---|---|
| POST | `/auth/register` | `{ email, password, name }` → `201 { accessToken, user }` and the refresh cookie. Always role `user` |
| POST | `/auth/login` | `{ email, password }` → `{ accessToken, user }` and the refresh cookie |
| POST | `/auth/refresh` | Uses the cookie, rotates it, returns a new `{ accessToken, user }` |
| POST | `/auth/logout` | Revokes the refresh token, clears the cookie (`204`) |
| GET | `/auth/me` | The current user |
| GET | `/auth/options` | `{ google, email }`: which sign-in features the server has configured |
| POST | `/auth/verify-email` | `{ token }` from the mail link → the user, now verified |
| POST | `/auth/resend-verification` | A new verification mail (login, one a minute) |
| POST | `/auth/forgot-password` | `{ email }` → `202`, the same whether or not the account exists |
| POST | `/auth/reset-password` | `{ token, password }` → `204`, every session ends |
| POST | `/auth/request-account-deletion` | Login: mails a 15-minute link to delete the account (`202`) |
| POST | `/auth/confirm-account-deletion` | `{ token }` from the link → `204`: the account and its chats are deleted, every session ends, posts stay as "Deleted user" |
| GET | `/auth/google` → `/auth/google/callback` | Google sign-in (page navigations, not fetch) |

### Admin (role `admin`; `401` without a login, `403` for other users)

| Method | Endpoint | Description |
|---|---|---|
| GET | `/admin/stats` | Users, posts, chats, AI usage (today, last 7 days, top users), settings |
| GET | `/admin/users?page=&limit=&q=` | Users, newest first, search by email or name |
| PATCH | `/admin/users/:id/role` | `{ role: "user" \| "admin" }`; not your own role; taking admin away ends their sessions |

`GET /health` returns `200 {"status":"ok","mongo":"up","postgres":"up"}` when MongoDB is connected and PostgreSQL answers `select 1` within 3 s, `503` otherwise. The deploy workflow and CI use it.

`GET /health/live` returns the MongoDB part only (`{"status":"ok","mongo":"up"}`), with no database query. The Docker healthcheck calls it every 30 s; if it queried PostgreSQL, the Neon compute would never suspend and would use up the free tier's compute hours.

### Posts

| Method | Endpoint | Description |
|---|---|---|
| POST | `/posts` | Create a post as the logged-in user (JSON, or `multipart/form-data` with an optional `picture`: PNG, JPEG, GIF, WebP or AVIF, up to 5 MB). Optional `tags`: up to 5, an array or a comma-separated string |
| GET | `/posts?page=&limit=&tag=` | One page of posts, newest first: `{ items, total, page, limit, pages }` (10 per page by default, at most 50); `tag` filters. Each post has `createdAt` and `updatedAt` |
| GET | `/posts/tags` | The most used tags with post counts |
| GET | `/posts/:id` | Get a post by id |
| PUT | `/posts/:id` | Update a post (owner or admin; JSON or `multipart/form-data`; without a file the picture is kept) |
| DELETE | `/posts/:id` | Delete a post (owner or admin) |

Uploaded images are served at `http://localhost:5050/<filename>`, from the local disk or, with `FILE_STORAGE=s3`, streamed from the private bucket (only `GET`/`HEAD` of a stored name reaches S3; cached for a year, since names never change).

### AI

| Method | Endpoint | Description |
|---|---|---|
| POST | `/ai/ask` | Non-streaming answer with sources |
| POST | `/ai/chat` | Streaming chat (UI message stream, SSE), needs `threadId`; the message is text or a voice recording |
| POST | `/ai/posts/:id/summary` | Two to four sentence summary of a post |
| POST | `/ai/posts/:id/tags` | 3 to 6 suggested tags (not saved) |
| GET | `/ai/search?q=&limit=&authorId=` | Semantic search, no LLM, works without an API key; `authorId` narrows it to one author's posts |
| GET | `/ai/threads` | The user's saved chats, newest first (no API key needed) |
| GET | `/ai/threads/:id` | A saved chat as AI SDK UI messages, for `useChat({ messages })` |
| DELETE | `/ai/threads/:id` | Delete a chat and the agent's memory of it |

### Examples

```bash
# sign up (or log in) and keep the access token
TOKEN=$(curl -s -X POST http://localhost:5050/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email": "john@example.com", "password": "a long password", "name": "John"}' | jq -r .accessToken)

# create a post with a picture (the author is the logged-in user)
curl -X POST http://localhost:5050/api/posts -H "Authorization: Bearer $TOKEN" \
  -F title="Hello" -F content="First post" -F picture=@./image.jpg

# update a post, keeping its picture (no file sent)
curl -X PUT "http://localhost:5050/api/posts/<post id>" -H "Authorization: Bearer $TOKEN" \
  -F title="Hello again"

# ask the blog
curl -X POST http://localhost:5050/api/ai/ask -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"question": "What did the blog say about vector indexes?"}'

# ask with memory for a thread (the same threadId keeps the conversation)
curl -X POST http://localhost:5050/api/ai/ask -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"question": "And what about the chunk size?", "threadId": "demo-thread-1"}'

# stream a chat turn (SSE, the Vercel AI SDK UI message format)
curl -N -X POST http://localhost:5050/api/ai/chat -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"threadId": "7b1f2c0e-1111-4d2a-9a7e-0c1b2a3d4e5f", "messages": [{"id": "m1", "role": "user", "parts": [{"type": "text", "text": "Who wrote about LangGraph?"}]}]}'

# summary and tags for a post
curl -X POST http://localhost:5050/api/ai/posts/<post id>/summary -H "Authorization: Bearer $TOKEN"
curl -X POST http://localhost:5050/api/ai/posts/<post id>/tags -H "Authorization: Bearer $TOKEN"

# semantic search
curl "http://localhost:5050/api/ai/search?q=vector%20index%20dimensions&limit=3"
```

## Documentation

| Document | What it covers |
|---|---|
| `docs/ai/REQUIREMENTS.md`, `ARCHITECTURE.md`, `API_CONTRACT.md`, `TECH_NOTES.md` | The AI feature: requirements and acceptance criteria, design, the HTTP contract of every route, verified technical facts |
| `docs/DATA_OWNERSHIP.md` | Which store owns which data, and the order of an account deletion |
| `docs/RUNBOOK_DEPLOY.md` | Deploys, rollback by hand, and what the automatic rollback cannot undo |
| `docs/IMPROVEMENT_PLAN.md` | The review checklist and what is done |
| `docs/agents/` | The guides the agent team works from: the loop, code style, backend and frontend guides, review checklist |
| `docs/INTERVIEW.md` | Notes for talking through the design choices |
| `e2e/README.md` | The browser tests: what is real, what is stubbed and why |
| `SECURITY.md` | Reporting a vulnerability |

## Demo

`docs/DEMO.md` has six demo posts (`docs/demo/posts.json`) and a click-through script: questions with known answers that show retrieval, memory, tool calls, the not-found path, prompt-injection resistance and index sync.

## Evaluation

`npm run ai:eval` runs 12 question and expected-post pairs (`eval/rag-cases.json`) over fixture posts (`eval/fixtures/posts.json`) with an in-memory vector store and the local embedder. It needs no MongoDB and no API key, prints a table with hit rate at k and MRR, and writes `eval/results/latest.json` (git-ignored). With `--llm` (and the selected provider's key), it also runs the agent on each case and asks a second model call to judge the answer and its citation. Without the flag it never calls a model, so it is free to run anytime.

## How the agent team built it (AI-assisted workflow)

```mermaid
flowchart LR
  AN[analyst: requirements, contract, architecture] --> BE[backend]
  AN --> FE[frontend]
  BE --> TS[tester]
  FE --> TS
  TS --> RV[reviewer]
  RV -->|confirmed issues| BE
  RV -->|confirmed issues| FE
```

The feature was built by a small team of agents, each with a written role. An analyst wrote the requirements, the API contract and the architecture (`docs/ai/`). A backend agent implemented the API, the RAG pipeline and the LangGraph agent. A frontend agent built the React client. A tester wrote the offline tests against the acceptance criteria in `REQUIREMENTS.md`. A reviewer checked the changes, the backend and frontend agents fixed the confirmed issues, and the tester re-ran the suite. A final human-guided pass added tests on the raw Claude request bodies and fixed what they caught. The role definitions live in `.claude/agents/`, and what they all read before writing anything - the loop and its gates, the code style, a guide per side and the review checklist - lives in `docs/agents/`, so the same team can be reused for the next feature and its output keeps reading like one author. Verified technical facts and hard constraints (model rules for Opus 5.5, package versions, the Atlas dimension rule) are recorded in `docs/ai/TECH_NOTES.md`, so each agent worked from the same facts. Later iterations (the Gemini provider, routing author questions to tools, provider error handling, saved chats) followed the same loop in one session: spec in `docs/ai/`, code, offline tests, review, then a manual check with `docs/DEMO.md`.

## Notes

- Users live in PostgreSQL; posts, vectors and chats stay in MongoDB and refer to the user's id. The access token is checked without a database read, so a role change reaches most routes at the next refresh (within 15 minutes); the admin routes read the role from the database on every request.
- Spending guards on the routes that call a model, cheapest first: a kill switch (`AI_ENABLED`), a cooldown after a provider `429` (no more requests to a provider that is refusing them), a per-IP rate limit, and an app-wide daily limit counted atomically in MongoDB, so it survives restarts and deploys. Each refusal is a clear JSON message with `Retry-After`; search keeps working. In production the provider is Gemini on the free tier (no billing on its Google project), and the AWS account is on the Free plan, which cannot incur charges.
- Post content is treated as data. The agent ignores instructions found inside posts and cites only the posts it read.

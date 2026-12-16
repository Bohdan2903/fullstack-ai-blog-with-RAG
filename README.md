# Posts REST API with AI features

[![CI](https://github.com/Bohdan2903/node-js-ai-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/Bohdan2903/node-js-ai-rag/actions/workflows/ci.yml)
[![Deploy](https://github.com/Bohdan2903/node-js-ai-rag/actions/workflows/deploy.yml/badge.svg)](https://github.com/Bohdan2903/node-js-ai-rag/actions/workflows/deploy.yml)

**Live demo: https://bohdan29-blog.duckdns.org** (AWS EC2, deployed by GitHub Actions)

A blog-posts REST API built with **Node.js**, **Express 5** and **MongoDB Atlas (Mongoose)**, extended into a small AI engineering project:

- **RAG** over the posts: chunking, local embeddings, Atlas Vector Search, semantic search
- **"Ask the blog" agent** in **LangGraph.js**: rewrite, retrieve, grade, answer with tools, memory per thread
- **Streaming chat** in the Vercel AI SDK UI message format (`useChat` compatible), with **saved chats** in a sidebar
- **One-shot AI actions**: post summary and suggested tags
- **Offline RAG evaluation**: hit rate at k and MRR, plus an optional answer-quality judge

LLM: switchable with `LLM_PROVIDER`: Claude (`claude-opus-5-5`, default) or Google Gemini (`gemini-flash-lite-latest`, has a free tier). Embeddings run locally (`Xenova/all-MiniLM-L6-v2`), so indexing needs no API key at all.

## Summary

This project started as a plain CRUD API for blog posts and was turned into a hands-on AI engineering showcase. The posts become a knowledge base: each post is split into chunks, embedded locally and stored in MongoDB Atlas Vector Search, and the index stays in sync with every create, update and delete. On top of it, a LangGraph.js agent answers questions about the blog. It turns a follow-up into a standalone search query, retrieves matching chunks and grades them. Then it either answers from the excerpts with numbered citations, goes to its tools for questions that search cannot answer (posts by an author, lists of posts), or says honestly that the blog has no answer. The agent's memory is kept per thread in MongoDB, and every finished turn is also saved as a transcript, so chats appear in a sidebar and survive a page reload. The Vercel AI SDK carries the agent's stream to a React chat (`useChat`) and powers one-shot actions such as post summaries and tags with native structured output. The LLM is switchable between Claude and Gemini, and provider limits come back as clear `429`/`503` errors. Retrieval quality is measured by an offline eval (hit rate at k, MRR), and 127 offline tests check the API contract, the graph, saved chats and the exact request bodies sent to Claude and Gemini.

**Tech:** Node.js · Express 5 · MongoDB Atlas + Vector Search · Mongoose · LangChain.js · LangGraph.js · Claude Opus 5.5 / Gemini · Vercel AI SDK 7 · Transformers.js · TypeScript · React 19 · Vite · node:test · Docker · Caddy · GitHub Actions · AWS (EC2, ECR, IAM OIDC, SSM, CloudWatch) · Terraform

## What's inside

- CRUD for posts (`author`, `title`, `content`, `picture`), with image upload via `express-fileupload`
- Every create, update and delete keeps the vector index in sync (errors are logged, the response is unchanged)
- AI endpoints under `/api/ai` (return `503` when the selected provider has no API key; posts CRUD keeps working)
- Feature modules under `src/modules/` (posts, ai), each layered router → controller → service → model; the AI engine is split into `rag/`, `agent/` and `repos/`

## Architecture

```mermaid
flowchart LR
  C[Client / useChat] -->|/api/posts| PC[PostController] --> PS[PostService]
  PS --> M[(posts)]
  PS -->|after write, errors logged| IX[ai/indexer]
  IX --> EM[local embeddings MiniLM 384d] --> VS[(post_chunks Atlas Vector Search)]
  C -->|/api/ai/chat SSE| AC[AiController] --> AS[AiService] --> G[LangGraph agent]
  G -->|rewrite, retrieve, grade| VS
  G -->|answer + ToolNode| LLM[LLM: Claude or Gemini]
  G -->|tools: get_post, posts_by_author, list_posts, search_posts| M
  G <-->|memory per threadId| CK[(MongoDB checkpoints)]
  AS -->|transcript per turn| TH[(chat_threads: saved chats for the UI)]
  G -->|stream.js: UI message chunks| C
```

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
| Chunking | Each post's content is split with `RecursiveCharacterTextSplitter`: 800 characters, overlap 100, so a fact on a chunk border is not lost. The title is prepended to every chunk before embedding, so short posts still match on their topic | `src/modules/ai/rag/chunking.js` |
| Embeddings | Every chunk becomes a 384-number vector with `Xenova/all-MiniLM-L6-v2`, run locally through Transformers.js: no API key, no cost, works offline in tests | `src/modules/ai/rag/embeddings.js` |
| Vector store | Chunks with their vectors and `postId`, `title`, `author` go to the `post_chunks` collection. **MongoDB Atlas Vector Search** keeps an ANN index on the `embedding` field (cosine similarity, 384 dimensions) with `postId` and `author` as filter fields | `src/modules/ai/rag/vectorStore.js`, `scripts/create-index.js` |
| Index sync | `PostService` re-indexes a post after create and update and removes its chunks after delete. A failure is logged, never fails the CRUD response; `npm run ai:reindex` repairs drift | `src/modules/posts/posts.service.ts`, `src/modules/ai/rag/indexer.js` |
| Retrieval | The question is embedded the same way and sent as a `$vectorSearch` aggregation stage (top k by meaning, not by keywords). Chunks are grouped so each post appears once, with its best score | `src/modules/ai/rag/retriever.js` |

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

- `src/modules/ai/agent/stream.js` turns the LangGraph stream into the Vercel AI SDK UI message stream (SSE): graph steps (`data-step`), answer text, tool calls with their input and output, and the sources. The React page reads it with `useChat`.
- **Agent memory**: LangGraph's `MongoDBSaver` checkpointer stores the full message history per `threadId` (collections `checkpoints`, `checkpoint_writes`), including thinking blocks and tool calls that the model needs to continue.
- **Saved chats**: after each finished turn the question, the answer and its sources are written to `chat_threads`. This transcript is a stable read model for the UI: the sidebar lists chats, `/ask/:threadId` reloads one, and deleting a chat removes the transcript and the agent memory together.

### 4. AI engineering techniques used

| Technique | Where |
|---|---|
| Retrieval-augmented generation with grounded citations | `src/modules/ai/rag/retriever.js`, `src/modules/ai/agent/graph.js`, `src/modules/ai/agent/prompts.js` |
| Query rewriting for follow-ups | `rewrite` node |
| Relevance grading and routing (answer, tools, not found) | `grade` node |
| Tool calling in a capped loop | `src/modules/ai/agent/tools.js`, `ToolNode`, `AI_MAX_STEPS` |
| Structured output with JSON Schema (Zod) | grade, rewrite (`withStructuredOutput(..., { method: "jsonSchema" })`), summary and tags (`Output.object`) |
| Conversation memory per thread | `MongoDBSaver` |
| Token streaming in a standard UI protocol | `@ai-sdk/langchain` `toUIMessageStream`, `useChat` |
| Prompt-injection defence: post text is data, never instructions | `src/modules/ai/agent/prompts.js`, demo post 6 |
| Provider abstraction: Claude or Gemini by one env var | `src/modules/ai/agent/models.js`, `src/modules/ai/agent/languageModel.js` |
| Provider errors mapped to `429`/`503`/`502`; raw upstream text only logged | `src/modules/ai/errors.js` |
| Cost bounds: step cap, top k, max tokens, one retry on Gemini | `src/modules/ai/config.js`, `src/modules/ai/agent/models.js` |
| Retrieval evaluation: hit rate at k, MRR, optional LLM-as-judge | `scripts/eval-rag.js` |
| Offline tests through dependency injection (fake models, in-memory stores) | `src/modules/ai/container.js`, `tests/fakes.js` |
| Contract tests on the raw request bodies sent to Claude and Gemini | `tests/request-body.test.js`, `tests/gemini.test.js` |

Full design: `docs/ai/ARCHITECTURE.md`. Requirements and acceptance criteria: `docs/ai/REQUIREMENTS.md`. HTTP contract: `docs/ai/API_CONTRACT.md`.

## Project structure

```
src/
  index.ts                  # entry: connects to MongoDB and starts the server
  app.ts                    # Express app (createApp), used by index.ts and tests; /api/health
  routes.ts                 # /api router: one sub-router per module (posts, ai; auth next)
  config/paths.ts           # project root and the uploads folder, independent of the cwd
  shared/
    http/                   # HttpError and the JSON error handler / 404
    storage/                # FileStorage interface + LocalDiskStorage (an S3 storage plugs in here)
  modules/
    posts/                  # posts.routes, posts.controller, posts.service, post.model (Mongoose),
                            # files.service (picture validation and naming, uses FileStorage)
    ai/                     # ai.routes, ai.controller, ai.service, rateLimit, config, errors,
                            # container (dependency injection)
      rag/                  # chunking, embeddings, vectorStore, indexer, retriever
      agent/                # LangGraph graph, tools, prompts, models (LangChain),
                            # languageModel (AI SDK), stream (UI message stream), actions
      repos/                # postsRepo (posts for the agent's tools), threadsRepo (saved chats)
scripts/              # create-index, reindex, eval-rag
eval/                 # rag-cases.json, fixtures/posts.json, results/ (git-ignored)
client/               # React + Vite UI (separate package): posts, "Ask the blog" with saved chats
tests/                # offline node:test suites and fakes
static/               # uploaded images
Dockerfile            # API image (model baked in, non-root, healthcheck)
client/Dockerfile     # web image: Vite build served by Caddy (client/Caddyfile proxies /api)
docker-compose.yml    # api + web on http://localhost:8080
.github/workflows/    # ci.yml: tests, builds, smoke test; deploy.yml: ECR + EC2 rollout
infra/                # Terraform: EC2, ECR, IAM (GitHub OIDC), SSM parameters, logs
deploy/               # production compose file and the deploy script run on the server
```

## Getting started

Requires Node.js 22.18+ (`nvm use` picks the version from `.nvmrc`). Node runs the TypeScript files directly by stripping the types, so there is no build step; `npm run typecheck` checks the types (CI runs it too).

### TypeScript

The backend is moving from JavaScript to TypeScript one layer at a time; `.js` and `.ts` files live side by side until it is done (`allowJs` in `tsconfig.json`).

- **No build step**: Node 22.18+ strips the types and runs `src/index.ts` as is, locally, in tests and in the Docker image. Only syntax Node can strip is allowed (`erasableSyntaxOnly`: no enums, namespaces or constructor parameter properties), and imports name the real file (`./app.ts`).
- **Type checking**: `tsc --noEmit` (TypeScript 7) with `strict` and `noUncheckedIndexedAccess`, as a CI step before the tests.
- **Done**: the entry point, `app`, `routes`, `config/`, `shared/` and the posts module. **Next**: `src/modules/ai/` (first `rag/` and `repos/`, then `agent/` and the AI routes, controller and service), the tests, then the React client.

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
| `api` | `Dockerfile` | Express API on Node 22 (Debian slim: `onnxruntime-node` needs glibc). Runs as the non-root `node` user, the embedding model is downloaded at build time, `HEALTHCHECK` calls `/api/health`. Uploads go to the `uploads` volume |

- `DB_URL` pointing at `localhost` does not work inside a container: use Atlas (add your IP to its Network Access list) or `host.docker.internal`.
- The one-off scripts run in the same image: `docker compose run --rm api npm run ai:reindex`.

### CI

`.github/workflows/ci.yml` runs on every pull request and push to `master`:

1. **API tests**: `npm ci` and the offline `node:test` suites on the Node version from `.nvmrc`.
2. **Client build**: `vite build`, the bundle is kept as the `client-dist` artifact.
3. **Docker images + smoke test**: both images are built with Buildx (layer cache in GitHub Actions), then started against a MongoDB service container. The job waits for `/api/health`, creates a post (which runs the embedding model inside the image), checks that its chunks were written, and checks that Caddy serves the app, falls back to `index.html` for client routes and proxies `/api`.

The workflow token is read-only, and a new push to a pull request cancels its previous run. The Docker job runs on an arm64 runner, the same architecture as the server.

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
  EC2 -->|awslogs| CW[(CloudWatch Logs)]
```

- **Infrastructure as code** (`infra/`, Terraform, S3 state with native locking): EC2 with an Elastic IP, a security group with only 80/443 open (no SSH, shell via Session Manager), ECR repositories with lifecycle rules, IAM roles, SSM parameters and a CloudWatch log group.
- **No AWS keys in GitHub**: the deploy workflow gets short-lived credentials through OIDC. The IAM role trusts only this repository's `master` branch and may only push to the two ECR repositories and run a command on this one instance.
- **Rollout**: after CI passes on `master`, `deploy.yml` builds arm64 images on a native arm runner, tags them with the commit SHA, pushes them to ECR, then runs `deploy/deploy.sh` on the instance through SSM. The script writes `api.env` from Parameter Store, pulls the images, starts them with `docker compose up --wait` and the workflow checks `/api/health` on the public URL.
- **Secrets** (`DB_URL`, `GEMINI_API_KEY`) are SecureString parameters. Terraform creates placeholders only, so the values never reach the state.
- **HTTPS**: the domain (`domain` in `infra/variables.tf`, a free DuckDNS subdomain) points at the Elastic IP, and Caddy gets and renews a Let's Encrypt certificate itself.
- **Cost guard**: a monthly AWS Budget with e-mail alerts; t4g.micro with `standard` CPU credits, so a CPU spike is throttled, not billed.

First-time setup:

```bash
export AWS_PROFILE=pet
infra/bootstrap-state.sh                       # once: S3 bucket for the Terraform state
cd infra && terraform init && terraform apply  # ~29 resources
aws ssm put-parameter --overwrite --type SecureString --name /posts-ai/env/DB_URL --value '...'
aws ssm put-parameter --overwrite --type SecureString --name /posts-ai/env/GEMINI_API_KEY --value '...'
# add the public_ip output to MongoDB Atlas > Network Access, then push to master
```

With `aws login` credentials, Terraform may need them exported first: `eval "$(aws configure export-credentials --format env)"`.

### Choosing the LLM

The agent and the one-shot actions run on the provider set by `LLM_PROVIDER`. Only `src/modules/ai/agent/models.js` (LangChain) and `src/modules/ai/agent/languageModel.js` (AI SDK) know about providers; the graph, RAG, streaming and client are provider-agnostic.

| Provider | `.env` | Cost | Notes |
|---|---|---|---|
| Claude | `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=...` | paid | Default. Opus 5.5 rules (no sampling params, effort instead of a thinking budget) are covered by `tests/request-body.test.js` |
| Gemini | `LLM_PROVIDER=gemini`, `GEMINI_API_KEY=...` | free tier with rate limits | Key at [Google AI Studio](https://aistudio.google.com/apikey). Covered by `tests/gemini.test.js`. On the free tier Google may use prompts to improve its products, so do not send private data |

Run `npm run ai:eval -- --llm` with each provider to compare answer quality on the same cases (it spends API quota).

### Environment variables

| Name | Required | Default | Purpose |
|---|---|---|---|
| `DB_URL` | yes | - | MongoDB connection string |
| `PORT` | no | `5050` | HTTP port |
| `TRUST_PROXY` | no | - | Express `trust proxy` behind a reverse proxy: a hop count (`1`), `true` or an address list. Without it the AI rate limit sees the proxy's IP, not the client's. `docker-compose.yml` sets `1` |
| `LLM_PROVIDER` | no | `anthropic` | `anthropic` (Claude) or `gemini` |
| `ANTHROPIC_API_KEY` | with `anthropic` | - | Anthropic API key. Without the selected provider's key the AI routes return `503` |
| `ANTHROPIC_MODEL` | no | `claude-opus-5-5` | Claude model |
| `GEMINI_API_KEY` | with `gemini` | - | Google AI Studio key |
| `GEMINI_MODEL` | no | `gemini-flash-lite-latest` | Gemini model (an alias for the newest Flash-Lite model; it answered when the Flash model was overloaded on the free tier) |
| `AI_MAX_TOKENS` | no | `16000` | Max output tokens per model call (Claude's thinking counts toward it) |
| `AI_MAX_STEPS` | no | `4` | Max tool rounds in the agent |
| `AI_HISTORY_TURNS` | no | `10` | Earlier user turns of a chat sent to the model on each answer (cost cap; memory keeps them all) |
| `AI_RATE_LIMIT_PER_MINUTE` | no | `20` | Model-calling requests per minute per client IP; `0` turns it off |
| `AI_ENABLED` | no | `true` | `false` pauses the model-calling routes (`503`) even with a key set; posts and search keep working |
| `AI_DAILY_LIMIT` | no | `200` | Model-calling requests per UTC day for the whole app, counted in MongoDB; over it `429` until midnight UTC. `0` turns it off |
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
| `npm test` | Offline tests (`node --test`): no network, no MongoDB, no API key |
| `npm run ai:create-index` | Create the Atlas vector index and the `postId` index, wait until queryable |
| `npm run ai:reindex` | Delete all chunks and re-index every post (idempotent) |
| `npm run ai:eval` | Offline RAG eval: hit rate at k, MRR. No MongoDB, no LLM calls |
| `npm run ai:eval -- --llm` | Also runs the agent and an LLM judge on each case (spends API quota, opt-in) |
| `npm run ai:eval -- --live` | Same retrieval metrics against Atlas (manual) |
| `npm run client` | Vite dev server for `client/` (proxies `/api` to the server) |

## API

Base URL: `/api`. Errors are `{ "message": "..." }`.

`GET /health` returns `200 {"status":"ok","db":"up"}` while MongoDB is connected and `503` otherwise. Docker and deploy checks use it.

### Posts

| Method | Endpoint | Description |
|---|---|---|
| POST | `/posts` | Create a post (JSON, or `multipart/form-data` with an optional `picture`: PNG, JPEG, GIF, WebP or AVIF, up to 5 MB). Optional `tags`: up to 5, an array or a comma-separated string |
| GET | `/posts?page=&limit=&tag=` | One page of posts, newest first: `{ items, total, page, limit, pages }` (10 per page by default, at most 50); `tag` filters |
| GET | `/posts/tags` | The most used tags with post counts |
| GET | `/posts/:id` | Get a post by id |
| PUT | `/posts` | Update a post (JSON or `multipart/form-data`, with `_id`; without a file the picture is kept) |
| DELETE | `/posts/:id` | Delete a post by id |

Uploaded images are served at `http://localhost:5050/<filename>`.

### AI

| Method | Endpoint | Description |
|---|---|---|
| POST | `/ai/ask` | Non-streaming answer with sources |
| POST | `/ai/chat` | Streaming chat (UI message stream, SSE), needs `threadId` |
| POST | `/ai/posts/:id/summary` | Two to four sentence summary of a post |
| POST | `/ai/posts/:id/tags` | 3 to 6 suggested tags (not saved) |
| GET | `/ai/search?q=&limit=&author=` | Semantic search, no LLM, works without an API key |
| GET | `/ai/threads` | Saved chats, newest first (no API key needed) |
| GET | `/ai/threads/:id` | A saved chat as AI SDK UI messages, for `useChat({ messages })` |
| DELETE | `/ai/threads/:id` | Delete a chat and the agent's memory of it |

### Examples

```bash
# create a post with a picture
curl -X POST http://localhost:5050/api/posts \
  -F author="John" -F title="Hello" -F content="First post" \
  -F picture=@./image.jpg

# update a post, keeping its picture (no file sent)
curl -X PUT http://localhost:5050/api/posts \
  -F _id="<post id>" -F title="Hello again"

# ask the blog
curl -X POST http://localhost:5050/api/ai/ask \
  -H 'Content-Type: application/json' \
  -d '{"question": "What did the blog say about vector indexes?"}'

# ask with memory for a thread (the same threadId keeps the conversation)
curl -X POST http://localhost:5050/api/ai/ask \
  -H 'Content-Type: application/json' \
  -d '{"question": "And what about the chunk size?", "threadId": "demo-thread-1"}'

# stream a chat turn (SSE, the Vercel AI SDK UI message format)
curl -N -X POST http://localhost:5050/api/ai/chat \
  -H 'Content-Type: application/json' \
  -d '{"threadId": "7b1f2c0e-1111-4d2a-9a7e-0c1b2a3d4e5f", "messages": [{"id": "m1", "role": "user", "parts": [{"type": "text", "text": "Who wrote about LangGraph?"}]}]}'

# summary and tags for a post
curl -X POST http://localhost:5050/api/ai/posts/<post id>/summary
curl -X POST http://localhost:5050/api/ai/posts/<post id>/tags

# semantic search
curl "http://localhost:5050/api/ai/search?q=vector%20index%20dimensions&limit=3"
```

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

The feature was built by a small team of agents, each with a written role. An analyst wrote the requirements, the API contract and the architecture (`docs/ai/`). A backend agent implemented the API, the RAG pipeline and the LangGraph agent. A frontend agent built the React client. A tester wrote the offline tests against the acceptance criteria in `REQUIREMENTS.md`. A reviewer checked the changes, the backend and frontend agents fixed the confirmed issues, and the tester re-ran the suite. A final human-guided pass added tests on the raw Claude request bodies and fixed what they caught. The role definitions live in `.claude/agents/`, so the same team can be reused for the next feature. Verified technical facts and hard constraints (model rules for Opus 5.5, package versions, the Atlas dimension rule) are recorded in `docs/ai/TECH_NOTES.md`, so each agent worked from the same facts. Later iterations (the Gemini provider, routing author questions to tools, provider error handling, saved chats) followed the same loop in one session: spec in `docs/ai/`, code, offline tests, review, then a manual check with `docs/DEMO.md`.

## Notes

- There is no authentication yet. Saved chats are shared by everyone who opens the app, because there are no users.
- Spending guards on the routes that call a model, cheapest first: a kill switch (`AI_ENABLED`), a cooldown after a provider `429` (no more requests to a provider that is refusing them), a per-IP rate limit, and an app-wide daily limit counted atomically in MongoDB, so it survives restarts and deploys. Each refusal is a clear JSON message with `Retry-After`; search keeps working. In production the provider is Gemini on the free tier (no billing on its Google project), and the AWS account is on the Free plan, which cannot incur charges.
- Post content is treated as data. The agent ignores instructions found inside posts and cites only the posts it read.

# Posts REST API with AI features

A blog-posts REST API built with **Node.js**, **Express 5** and **MongoDB Atlas (Mongoose)**, extended into a small AI engineering project:

- **RAG** over the posts: chunking, local embeddings, Atlas Vector Search, semantic search
- **"Ask the blog" agent** in **LangGraph.js**: rewrite, retrieve, grade, answer with tools, memory per thread
- **Streaming chat** in the Vercel AI SDK UI message format (`useChat` compatible)
- **One-shot AI actions**: post summary and suggested tags
- **Offline RAG evaluation**: hit rate at k and MRR, plus an optional answer-quality judge

LLM: switchable with `LLM_PROVIDER`: Claude (`claude-opus-5-5`, default) or Google Gemini (`gemini-flash-lite-latest`, has a free tier). Embeddings run locally (`Xenova/all-MiniLM-L6-v2`), so indexing needs no API key at all.

## Summary

This project started as a plain CRUD API for blog posts and was turned into a hands-on AI engineering showcase. The posts become a knowledge base: each post is split into chunks, embedded locally and stored in MongoDB Atlas Vector Search, and the index stays in sync with every create, update and delete. On top of it, a LangGraph.js agent answers questions about the blog. It rewrites the question, retrieves matching chunks, grades their relevance, and then either answers with numbered citations (calling its own tools when it needs more) or says honestly that the blog has no answer. Conversations keep their memory per thread in MongoDB. The Vercel AI SDK carries the agent's stream to a React chat (`useChat`) and powers one-shot actions such as post summaries and tags with native structured output. Retrieval quality is measured by an offline eval (hit rate at k, MRR), and 73 offline tests check the API contract, the graph and the exact request bodies sent to Claude.

**Tech:** Node.js · Express 5 · MongoDB Atlas + Vector Search · Mongoose · LangChain.js · LangGraph.js · Claude Opus 5.5 / Gemini · Vercel AI SDK 7 · Transformers.js · React 19 · Vite · node:test

## What's inside

- CRUD for posts (`author`, `title`, `content`, `picture`), with image upload via `express-fileupload`
- Every create, update and delete keeps the vector index in sync (errors are logged, the response is unchanged)
- AI endpoints under `/api/ai` (return `503` when the selected provider has no API key; posts CRUD keeps working)
- Layered structure: router → controller → service → model; AI code lives in `ai/`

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
  G -->|stream.js: UI message chunks| C
```

Agent graph:

```mermaid
flowchart TD
  S([START]) --> RW[rewrite] --> RT[retrieve] --> GR[grade]
  GR -->|relevant| AG[agent]
  GR -->|not relevant| NF[not_found, no model call]
  AG -->|tool calls, steps < AI_MAX_STEPS| TN[tools] --> AG
  AG -->|final answer| E([END])
  NF --> E
```

Full design: `docs/ai/ARCHITECTURE.md`. Requirements and acceptance criteria: `docs/ai/REQUIREMENTS.md`. HTTP contract: `docs/ai/API_CONTRACT.md`.

## Project structure

```
index.js              # entry: connects to MongoDB and starts the server
app.js                # Express app (createApp), used by index.js and tests
router.js             # API routes; mounts /api/ai
PostController.js     # request/response handling
PostService.js        # business logic, calls the indexer after writes
FileService.js        # saving uploaded files
Post.js               # Mongoose model
AiController.js       # AI request validation and error mapping
AiService.js          # ask, chat, summarize, suggest tags, search
aiRouter.js           # /api/ai routes, API key check
ai/                   # config, models, embeddings, chunking, vector store, indexer,
                      # retriever, tools, graph, prompts, actions, stream, container (DI)
scripts/              # create-index, reindex, eval-rag
eval/                 # rag-cases.json, fixtures/posts.json, results/ (git-ignored)
client/               # React + Vite UI (separate package)
static/               # uploaded images
```

## Getting started

Requires Node.js 22+ (the Vercel AI SDK 7 packages declare `node >= 22`; the test suite also passes on 20.19, which is the minimum for `--env-file-if-exists`).

```bash
npm install
cp .env.example .env     # set DB_URL, and an LLM key (see "Choosing the LLM" below)
npm run ai:create-index  # once: creates the Atlas vector index on post_chunks (takes a few minutes)
npm run ai:reindex       # once: indexes the posts that already exist
npm run dev              # starts the server on http://localhost:5050
```

The first indexing run downloads the MiniLM embedding model (about 25 MB) into the local cache.

> On macOS, port 5000 is taken by AirPlay Receiver, which is why the default port is 5050.

### Choosing the LLM

The agent and the one-shot actions run on the provider set by `LLM_PROVIDER`. Only `ai/models.js` (LangChain) and `ai/languageModel.js` (AI SDK) know about providers; the graph, RAG, streaming and client are provider-agnostic.

| Provider | `.env` | Cost | Notes |
|---|---|---|---|
| Claude | `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=...` | paid | Default. Opus 5.5 rules (no sampling params, effort instead of a thinking budget) are covered by `tests/request-body.test.js` |
| Gemini | `LLM_PROVIDER=gemini`, `GEMINI_API_KEY=...` | free tier with rate limits | Key at [Google AI Studio](https://aistudio.google.com/apikey). Covered by `tests/gemini.test.js`. On the free tier Google may use prompts to improve its products, so do not send private data |

Run `npm run ai:eval` with each provider to compare answer quality on the same cases.

### Environment variables

| Name | Required | Default | Purpose |
|---|---|---|---|
| `DB_URL` | yes | - | MongoDB connection string |
| `PORT` | no | `5050` | HTTP port |
| `LLM_PROVIDER` | no | `anthropic` | `anthropic` (Claude) or `gemini` |
| `ANTHROPIC_API_KEY` | with `anthropic` | - | Anthropic API key. Without the selected provider's key the AI routes return `503` |
| `ANTHROPIC_MODEL` | no | `claude-opus-5-5` | Claude model |
| `GEMINI_API_KEY` | with `gemini` | - | Google AI Studio key |
| `GEMINI_MODEL` | no | `gemini-flash-lite-latest` | Gemini model (an alias for the newest Flash-Lite model; it answered when the Flash model was overloaded on the free tier) |
| `AI_MAX_TOKENS` | no | `16000` | Max output tokens per model call (Claude's thinking counts toward it) |
| `AI_MAX_STEPS` | no | `4` | Max tool rounds in the agent |
| `RAG_TOP_K` | no | `4` | Posts retrieved per question |
| `AI_EMBEDDING_MODEL` | no | `Xenova/all-MiniLM-L6-v2` | Local embedding model (must produce 384 dimensions) |
| `AI_VECTOR_INDEX` | no | `post_chunks_vector_index` | Atlas vector search index name |
| `AI_CHUNK_SIZE` | no | `800` | Chunk size in characters |
| `AI_CHUNK_OVERLAP` | no | `100` | Chunk overlap in characters |

## npm scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the server with nodemon |
| `npm test` | Offline tests (`node --test`): no network, no MongoDB, no API key |
| `npm run ai:create-index` | Create the Atlas vector index and the `postId` index, wait until queryable |
| `npm run ai:reindex` | Delete all chunks and re-index every post (idempotent) |
| `npm run ai:eval` | Offline RAG eval: hit rate at k, MRR; answer quality if the selected provider has a key |
| `npm run ai:eval -- --live` | Same retrieval metrics against Atlas (manual) |
| `npm run client` | Vite dev server for `client/` (proxies `/api` to the server) |

## API

Base URL: `/api`. Errors are `{ "message": "..." }`.

### Posts

| Method | Endpoint | Description |
|---|---|---|
| POST | `/posts` | Create a post (JSON, or `multipart/form-data` with an optional `picture` file) |
| GET | `/posts` | Get all posts |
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

`npm run ai:eval` runs 12 question and expected-post pairs (`eval/rag-cases.json`) over fixture posts (`eval/fixtures/posts.json`) with an in-memory vector store and the local embedder. It needs no MongoDB and no API key, prints a table with hit rate at k and MRR, and writes `eval/results/latest.json` (git-ignored). With the selected provider's key set, it also runs the agent on each case and asks a second model call to judge the answer and its citation.

## How the agent team built it

The feature was built by a small team of agents, each with a written role. An analyst wrote the requirements, the API contract and the architecture (`docs/ai/`). A backend agent implemented the API, the RAG pipeline and the LangGraph agent. A frontend agent built the React client. A tester wrote the offline tests against the acceptance criteria in `REQUIREMENTS.md`. A reviewer checked the changes, the backend and frontend agents fixed the confirmed issues, and the tester re-ran the suite. A final human-guided pass added tests on the raw Claude request bodies and fixed what they caught. The role definitions live in `.claude/agents/`, so the same team can be reused for the next feature. Verified technical facts and hard constraints (model rules for Opus 5.5, package versions, the Atlas dimension rule) are recorded in `docs/ai/TECH_NOTES.md`, so each agent worked from the same facts.

## Notes

- There is no authentication or rate limiting yet. The AI endpoints call a paid API, so do not expose them publicly without a limit.
- Post content is treated as data. The agent ignores instructions found inside posts and cites only the posts it read.

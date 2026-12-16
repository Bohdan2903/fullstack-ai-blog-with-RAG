# Architecture

Express 5 + ESM. Layers stay as in the existing code: router → controller → service → model. AI code adds an AI layer (`src/modules/ai/`: `rag/`, `agent/`, `repos/`) that the services call. Nothing in that layer depends on Express.

## 1. Modules

```
src/
  index.ts                app entry: connects to MongoDB, listens, warms up the embedder
  app.ts                  createApp: JSON, static uploads, /api router, /api/health, errors
  routes.ts               /api router: mounts the posts router at /posts and the AI router at /ai
  config/paths.ts         project root and the uploads folder
  shared/http/            HttpError, errorHandler (JSON 404 and errors)
  shared/storage/         FileStorage interface, LocalDiskStorage (S3 can implement the same interface)

src/modules/posts/
  posts.routes.ts         CRUD routes
  posts.controller.ts     PUT accepts multipart
  posts.service.ts        calls indexing after create/update/delete
  post.model.ts           Mongoose model
  files.service.ts        picture validation and naming, stores through FileStorage

src/modules/ai/
  ai.routes.ts            express.Router mounted at /api/ai (API key check, rate limit)
  ai.controller.ts        ask, chat, summary, tags, search, listThreads, getThread, deleteThread (validate, call service, map errors)
  ai.service.ts           ask, chat, summarize, suggestTags, search, listThreads, getThread, deleteThread
  rateLimit.ts            per-IP limit on the routes that call a model
  config.ts               reads env, defaults (section 3 of API_CONTRACT.md)
  errors.ts               classifyAiError: provider error → 429 / 503 / 502 with a safe message
  container.ts            dependency injection: real deps in the app, fakes in tests (setAiDeps)
  rag/
    embeddings.ts         LocalEmbeddings extends Embeddings (@huggingface/transformers, lazy, once)
    chunking.ts           RecursiveCharacterTextSplitter wrapper, post → chunk docs
    vectorStore.ts        interface { addChunks, deleteByPostId, search, ensureIndex }
                          + AtlasVectorStore (raw $vectorSearch on post_chunks)
                          + MemoryVectorStore (tests and offline eval)
    indexer.ts            indexPost, reindexPost, removePost, reindexAll (used by services and scripts)
    retriever.ts          search(query, { k, author }) → chunk hits, grouped to unique source posts
  agent/
    models.ts             LangChain chat model per effort level: ChatAnthropic or ChatGoogleGenerativeAI (LLM_PROVIDER)
    languageModel.ts      AI SDK model for one-shot actions: @ai-sdk/anthropic or @ai-sdk/google
    tools.ts              LangChain tools: search_posts, get_post, posts_by_author, list_posts
    graph.ts              LangGraph StateGraph (section 4), compiled with MongoDBSaver checkpointer
    prompts.ts            system prompts, instruction to ignore instructions inside posts
    actions.ts            summary (generateText + Output.object), tags (structured output), via languageModel.ts
    stream.ts             graph stream → AI SDK UI message stream (@ai-sdk/langchain toUIMessageStream)
  repos/
    postsRepo.ts          read access to posts for the tools (Mongo; in-memory for tests and eval)
    threadsRepo.ts        saved chats (chat_threads), per user: recordTurn, list, get, delete (Mongo; in-memory)

scripts/
  create-index.ts         ai:create-index
  reindex.ts              ai:reindex
  eval-rag.ts             ai:eval (offline by default, --live for Atlas)

eval/
  rag-cases.json          question → expected post id pairs
  fixtures/posts.json     posts used by the offline eval and tests
  results/                git-ignored output

client/                   React + Vite app (separate package, own package.json)
  src/api.ts              fetch helpers for posts CRUD and AI actions
  src/pages/              PostsList, PostForm, PostPage, AskPage (chat + saved-chat sidebar, /ask/:threadId)
  src/components/         Status (loading and error boxes)
  vite.config.ts          proxy /api and image files to PORT 5050
```

Controllers and services follow the existing style: plain classes exported as singletons. Controllers throw `HttpError` (provider failures are `UpstreamError`, an `HttpError`), and the shared `errorHandler` answers them.

Note: the code was first written as flat files at the root with an `ai/` folder. It now lives in feature modules under `src/` (`src/modules/posts/`, `src/modules/ai/` with `rag/`, `agent/` and `repos/` inside); `scripts/` and `eval/` stay at the root. The layers are unchanged.

## 2. Data flow

### 2.1 Indexing on write

```mermaid
flowchart LR
  C[Client] -->|POST/PUT/DELETE /api/posts| R[posts.routes]
  R --> PC[PostController]
  PC --> PS[PostService]
  PS -->|save/delete| M[(posts)]
  PS -->|after write, errors logged| IX[rag/indexer]
  IX --> CH[chunking: split]
  CH --> EM[embeddings: MiniLM 384d, local]
  EM --> VS[(post_chunks, Atlas Vector Search)]
```

### 2.2 Ask the blog (streaming)

```mermaid
flowchart LR
  UI[useChat] -->|POST /api/ai/chat threadId| AR[ai.routes]
  AR --> AC[AiController.chat]
  AC --> AS[AiService.chat]
  AS --> G[LangGraph graph]
  G <-->|per threadId| CK[(MongoDBSaver checkpoints)]
  G --> LLM[ChatAnthropic claude-opus-5-5]
  G --> RT[retriever] --> VS[(post_chunks)]
  G --> TL[tools: get_post, posts_by_author, list_posts, search_posts] --> M[(posts)]
  G -->|graph updates| ST[stream.ts toUIMessageStream]
  ST -->|UI message stream SSE| UI
```

### 2.3 One-shot actions and search

```mermaid
flowchart LR
  UI[Post page] -->|POST /api/ai/posts/:id/summary or tags| AC[AiController]
  AC --> AA[ai/actions: generateText + Output.object, @ai-sdk/anthropic]
  AA --> M[(posts)]
  UI -->|GET /api/ai/search| AC2[AiController.search] --> RT[retriever] --> VS[(post_chunks)]
```

## 3. LangGraph graph

Compiled with `MongoDBSaver` as checkpointer. Each request passes `configurable.thread_id = "<userId>:<threadId>"` (`memoryKey` in `ai.service.ts`): thread ids come from the client, so the user id in the key keeps one user from continuing another's conversation. All AI routes except search need a login (`requireAuth` from `src/modules/auth/`).

Two stores per thread, on purpose: the checkpointer is the agent's memory (raw messages with thinking blocks and tool calls, needed to continue the conversation), and `chat_threads` (`src/modules/ai/repos/threadsRepo.ts`) is the UI transcript (question, final answer, sources per turn), written after each finished turn. The UI loads saved chats from the transcript, so it never depends on the checkpoint format. Deleting a chat removes both.

State (`Annotation.Root`):

| Field | Type | Set by |
|---|---|---|
| `messages` | `BaseMessage[]`, reducer appends, keeps Anthropic content blocks intact | user input, agent, tools |
| `question` | string | input (last user text) |
| `searchQuery` | string | rewrite |
| `hits` | chunk hits from the retriever | retrieve |
| `relevant` | boolean: the excerpts help | grade |
| `needsTools` | boolean: excerpts do not help, but the tools can answer (author, list of posts, post by title) | grade |
| `sources` | `{ postId, title, author }[]`, deduplicated, merged by postId | retrieve, tools |
| `steps` | number, tool rounds so far | agent |
| `answer` | string | agent (final) or not_found |

Nodes and edges:

```mermaid
flowchart TD
  S([START]) --> RW[rewrite<br/>effort low, structured: standalone query<br/>skipped on the first message of a thread]
  RW --> RT[retrieve<br/>retriever.search, top k]
  RT --> GR[grade<br/>effort low, structured: relevant, needsTools]
  GR -->|relevant| AG[agent<br/>effort medium, bindTools 4 tools, context in system prompt]
  GR -->|needsTools: excerpts dropped| AG
  GR -->|neither| NF[not_found<br/>fixed answer, no model call]
  AG -->|tool_calls and steps < AI_MAX_STEPS| TN[tools<br/>ToolNode]
  TN --> AG
  AG -->|no tool_calls or steps at limit| E([END])
  NF --> E
```

Rules:
- `rewrite` runs only for follow-ups (a first message is searched as is). `grade` always runs, even with no hits, so a question about an author still reaches the tools when the vector index returns nothing.
- `rewrite`, `grade` use the chat model (`ChatAnthropic` or `ChatGoogleGenerativeAI`) with `outputConfig.effort: "low"` and `withStructuredOutput(schema, { method: "jsonSchema" })`.
- `agent` uses `outputConfig.effort: "medium"` and `bindTools(tools)` with the default tool choice. It never sets `thinking`, `temperature`, or `tool_choice`.
- `agent` at the step limit calls the model once more with the tools still defined but `tool_choice: "none"` (the history holds tool calls, which the API rejects without tools), so it writes an answer from what it has; the answer includes a note that the search was limited.
- Citations: the system prompt lists sources as `[1] title (author)`. The model cites with `[n]`. The `agent` node drops sources not read by a tool or retrieval (checked in a unit test, AC-10).
- Grade and tools output are truncated to 2000 characters per post.
- `stream.ts` subscribes to the graph with `streamMode` covering messages and updates. It maps node names to `data-step` chunks, model text to text deltas, tool calls and results to tool chunks, and writes `data-sources` at the end.

## 4. Key decisions

| Decision | Why |
|---|---|
| Local embeddings (MiniLM, 384d) | Claude has no embeddings API; no second key; runs in tests and eval offline. |
| Atlas Vector Search behind an interface | Tests and eval use an in-memory store; the Atlas store is only used in the app and `--live`. |
| Index writes in the service layer, errors logged | Keeps CRUD responses unchanged; `ai:reindex` repairs drift. |
| LangGraph with explicit grade node | The "not found" path is a graph branch, not a prompt hope; it is testable offline. |
| Tool loop with `ToolNode` and a step cap | Real tool calling is visible in the UI; cost is bounded. |
| `MongoDBSaver` memory keyed by `userId:threadId` | Memory lives in the same database; no extra store; chats are private per user. |
| Two endpoints for chat: `/ask` JSON, `/chat` stream | `/ask` is simple to test and curl; `/chat` serves `useChat`. |
| AI SDK only for one-shot actions | Native structured output (`Output.object`) for summary and tags; the agent stays on LangChain. |
| Provider switch in two factories | Only `models.ts` and `languageModel.ts` know Claude or Gemini; graph, RAG, stream and client are provider-agnostic. Gemini adds a free tier. |
| `needsTools` in the grade step | Search cannot answer "which posts did Max write?"; the grade step routes such questions to the tools instead of not_found. |
| Transcript store next to the checkpointer | The UI needs a stable list of past chats; the checkpoint format (thinking blocks, tool calls) is an internal detail of LangGraph. |
| Raw `$vectorSearch` instead of `@langchain/mongodb` | `@langchain/mongodb` pins an older mongodb driver than mongoose uses; the aggregation stage is a few lines. |
| `method: "jsonSchema"` everywhere | Opus 5.5 rejects forced tool choice used by default function calling. |
| No Managed Agents | The brief asks for LangGraph.js; the loop runs in this app. |

## 5. Testing layout

- `tests/` (TypeScript, `node:test`, no database and no LLM calls): `posts` (CRUD, index sync, uploads, errors, health), `posts-list` (tags, pagination), `ai-http` (AI routes, provider error mapping), `usage-guard` (spending guards), `agent` (graph paths, citations, memory, step limit, retrieval), `chat-stream` (UI message stream, abort), `threads` (saved chats, isolation between users), `auth` (register, login, refresh rotation, logout, token checks, on an in-memory PGlite with the real migrations), `account-mail` (verification and reset links, memory mailer), `google-auth` (Google sign-in: the real client against a fake token endpoint and a local key set), `providers` (provider selection, raw Claude and Gemini request bodies through a fake fetch). The app runs on an ephemeral port with fakes from `tests/fakes.ts`.
- Runner: `node --test`. No network, no MongoDB, no API key. 123 tests.
- `npm run ai:eval` is a script, not a test, so it does not run in `npm test`.

## 6. Open items

All items from the first build are closed (adapter signatures and `useChat` shapes were checked against the installed packages; AC-1 to AC-29 are covered by tests). Left for later: authentication and per-user chats, a rate limit for the AI routes, a multilingual embedding model.

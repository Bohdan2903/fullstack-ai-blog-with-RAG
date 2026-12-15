# Architecture

Express 5 + ESM. Layers stay as in the existing code: router → controller → service → model. AI code adds an `ai/` layer that the services call. Nothing in the `ai/` layer depends on Express.

## 1. Modules

```
index.js                  app entry (unchanged, mounts /api and static)
router.js                 existing post routes + mounts ai router under /api/ai
PostController.js         existing; PUT accepts multipart
PostService.js            existing; calls indexing after create/update/delete

ai/
  config.js               reads env, defaults (section 3 of API_CONTRACT.md)
  models.js               ChatAnthropic factory per effort level (low, medium), ANTHROPIC_MODEL
  embeddings.js           LocalEmbeddings extends Embeddings (@huggingface/transformers, lazy, once)
  chunking.js             RecursiveCharacterTextSplitter wrapper, post → chunk docs
  vectorStore.js          interface { addChunks, deleteByPostId, search, ensureIndex }
                          + AtlasVectorStore (MongoDBAtlasVectorSearch on post_chunks)
                          + MemoryVectorStore (tests and offline eval)
  indexer.js              indexPost, reindexPost, removePost, reindexAll (used by services and scripts)
  retriever.js            search(query, { k, author }) → chunk hits, grouped to unique source posts
  tools.js                LangChain tools: search_posts, get_post, posts_by_author, list_posts
  graph.js                LangGraph StateGraph (section 4), compiled with MongoDBSaver checkpointer
  prompts.js              system prompts, instruction to ignore instructions inside posts
  actions.js              summary (generateText + Output.object), tags (structured output), via @ai-sdk/anthropic
  stream.js               graph stream → AI SDK UI message stream (@ai-sdk/langchain toUIMessageStream)

AiController.js            ask, chat, summary, tags, search (thin: validate, call service, map errors)
AiService.js              ask(question, threadId), chat(threadId, text), summarize(post), suggestTags(post), search(q, opts)
aiRouter.js               express.Router mounted at /api/ai

scripts/
  create-index.js         ai:create-index
  reindex.js              ai:reindex
  eval-rag.js             ai:eval (offline by default, --live for Atlas)

eval/
  rag-cases.json          question → expected post id pairs
  fixtures/posts.json     posts used by the offline eval and tests
  results/                git-ignored output

client/                   React + Vite app (separate package, own package.json)
  src/api.js              fetch helpers for posts CRUD and AI actions
  src/pages/              PostsList, PostForm, PostPage, AskPage
  src/components/         ToolCallView, SourceLinks, ...
  vite.config.js          proxy /api and image files to PORT 5050
```

Controllers and services follow the existing style: plain classes exported as singletons, errors mapped in one `handleError` per controller.

Note: the existing code keeps controllers, services, router and model in flat files at the root. The AI feature adds `ai/`, `scripts/` and `eval/` subfolders and keeps `AiController.js`, `AiService.js` and `aiRouter.js` at the root, next to the existing files. Existing files are not moved.

## 2. Data flow

### 2.1 Indexing on write

```mermaid
flowchart LR
  C[Client] -->|POST/PUT/DELETE /api/posts| R[router.js]
  R --> PC[PostController]
  PC --> PS[PostService]
  PS -->|save/delete| M[(posts)]
  PS -->|after write, errors logged| IX[ai/indexer]
  IX --> CH[chunking: split]
  CH --> EM[embeddings: MiniLM 384d, local]
  EM --> VS[(post_chunks, Atlas Vector Search)]
```

### 2.2 Ask the blog (streaming)

```mermaid
flowchart LR
  UI[useChat] -->|POST /api/ai/chat threadId| AR[routes/ai]
  AR --> AC[AiController.chat]
  AC --> AS[AiService.chat]
  AS --> G[LangGraph graph]
  G <-->|per threadId| CK[(MongoDBSaver checkpoints)]
  G --> LLM[ChatAnthropic claude-opus-5-5]
  G --> RT[retriever] --> VS[(post_chunks)]
  G --> TL[tools: get_post, posts_by_author, list_posts, search_posts] --> M[(posts)]
  G -->|graph updates| ST[stream.js toUIMessageStream]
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

Compiled with `MongoDBSaver` as checkpointer. Each request passes `configurable.thread_id = threadId`.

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
- `stream.js` subscribes to the graph with `streamMode` covering messages and updates. It maps node names to `data-step` chunks, model text to text deltas, tool calls and results to tool chunks, and writes `data-sources` at the end.

## 4. Key decisions

| Decision | Why |
|---|---|
| Local embeddings (MiniLM, 384d) | Claude has no embeddings API; no second key; runs in tests and eval offline. |
| Atlas Vector Search behind an interface | Tests and eval use an in-memory store; the Atlas store is only used in the app and `--live`. |
| Index writes in the service layer, errors logged | Keeps CRUD responses unchanged; `ai:reindex` repairs drift. |
| LangGraph with explicit grade node | The "not found" path is a graph branch, not a prompt hope; it is testable offline. |
| Tool loop with `ToolNode` and a step cap | Real tool calling is visible in the UI; cost is bounded. |
| `MongoDBSaver` memory keyed by `threadId` | Memory lives in the same database; no extra store. |
| Two endpoints for chat: `/ask` JSON, `/chat` stream | `/ask` is simple to test and curl; `/chat` serves `useChat`. |
| `@ai-sdk/anthropic` only for one-shot actions | Native structured output (`Output.object`) for summary and tags; the agent stays on LangChain. |
| `method: "jsonSchema"` everywhere | Opus 5.5 rejects forced tool choice used by default function calling. |
| No Managed Agents | The brief asks for LangGraph.js; the loop runs in this app. |

## 5. Testing layout

- `test/ai/chunking.test.js`, `test/ai/retriever.test.js`, `test/ai/graph.test.js` (fake chat models, in-memory store), `test/ai/stream.test.js`, `test/posts-indexing.test.js` (service hooks with a fake indexer), `test/http/ai.test.js` (supertest-free: `app` on an ephemeral port with fakes).
- Runner: `node --test`. No network, no MongoDB, no Anthropic key.
- `npm run ai:eval` is a script, not a test, so it does not run in `npm test`.

## 6. Open items for the team

- Backend: confirm `@ai-sdk/langchain` 3.x adapter signature and `MongoDBAtlasVectorSearch` with the mongodb 7 collection against the installed packages before wiring (TECH_NOTES section "Embeddings and vector store").
- Frontend: confirm `@ai-sdk/react` 4.x `useChat` transport and message part shapes against the installed package.
- Tester: check AC-1 to AC-29 in REQUIREMENTS.md.

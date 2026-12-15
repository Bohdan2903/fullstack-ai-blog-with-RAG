# AI features: requirements

## 1. Goal

Turn the existing Posts REST API into a portfolio piece that shows practical AI engineering on the blog posts:
retrieval-augmented generation (RAG), an agent with tool calling and memory, a streaming chat UI, one-shot AI actions,
and a measurable RAG evaluation. The project stays small and idiomatic. Quality of the engineering matters more than feature count.

## 2. Users and stories

| Who | Story |
|---|---|
| API consumer | As a client, I can ask a question in natural language and get an answer with links to the posts it came from, or an honest "not found". |
| API consumer | As a client, I can stream the answer and see the agent's steps and tool calls as they happen. |
| API consumer | As a client, I can ask for a summary and suggested tags for a post. |
| Reader (web UI) | I can list, create, edit, delete posts, and upload a picture. |
| Reader (web UI) | I can open a post, press "Summarize" or "Suggest tags", and see the result. |
| Reader (web UI) | I can chat with "Ask the blog", see which tools it called, and open the source posts. |
| Developer | I can build the vector index, backfill existing posts, and measure retrieval quality without a network or an API key. |
| Developer | Posts I create, update or delete are reflected in the search index without a manual step. |

## 3. Functional requirements

### 3.1 Indexing (RAG)

- FR-1 Each post is split into chunks (`RecursiveCharacterTextSplitter`, `chunkSize` and `chunkOverlap` from env). Each chunk is embedded and stored in the `post_chunks` collection with metadata `postId`, `title`, `author`, `chunkIndex`, `text`, `embedding`.
- FR-2 Embeddings are computed locally with `Xenova/all-MiniLM-L6-v2` (384 dimensions) through `@huggingface/transformers`. No API key is needed for indexing. The model loads lazily, once per process.
- FR-3 On post create, the post is indexed after it is saved.
- FR-4 On post update, the chunks of that post are deleted by `postId` and the post is re-indexed.
- FR-5 On post delete, all chunks with that `postId` are deleted.
- FR-6 Indexing failures do not roll back the post write. The error is logged and the response is unchanged. `ai:reindex` repairs the index.
- FR-7 `npm run ai:create-index` creates the Atlas Vector Search index `post_chunks_vector_index` (`numDimensions` 384, `similarity` cosine, filter fields `postId` and `author`) and polls until it is queryable. It is never run at server start.
- FR-8 `npm run ai:reindex` deletes all chunks and re-indexes every post in the `posts` collection. It is idempotent.

### 3.2 Retrieval

- FR-9 `search(query, { k, author? })` returns the top `k` chunks by vector similarity, grouped so that each source post appears once in the sources list.
- FR-10 `author` is an optional pre-filter (`$vectorSearch.filter`).

### 3.3 "Ask the blog" agent (LangGraph.js)

- FR-11 The agent is a LangGraph `StateGraph` with these steps: rewrite the question, retrieve, grade relevance, answer, or take the "not found" path.
- FR-12 Query rewrite turns the user's message (and the last turn of the thread, if any) into a standalone search query.
- FR-13 Grading asks the model, with structured output, whether the retrieved chunks can answer the question. If not, the graph goes to the "not found" node and returns an honest "I could not find this in the blog" answer. It does not call the LLM for free-form text in that branch.
- FR-14 The answer node calls the model with the retrieved context and four tools bound with `bindTools`:
  - `search_posts(query, limit?)`: semantic search, returns post summaries.
  - `get_post(postId)`: full post.
  - `posts_by_author(author)`: list of posts by an author.
  - `list_posts(limit?)`: most recent posts, title and author only.
  The model may call tools in a loop (`ToolNode`) until it produces a final answer. The loop is capped at a fixed number of steps (env `AI_MAX_STEPS`, default 4).
- FR-15 The final answer cites sources inline as `[1]`, `[2]`, referring to entries in `sources`. Every source is a post that was actually read (retrieved or fetched by a tool). The model must not cite posts it did not see.
- FR-16 Conversation memory is kept per `threadId` with `MongoDBSaver` (`@langchain/langgraph-checkpoint-mongodb`), stored in the same database. The client sends a `threadId` (UUID) and the server sends only the new user message on each turn.
- FR-17 The final state returns `{ answer, sources }`, where `sources` is `[{ postId, title, author }]`.

### 3.4 HTTP endpoints for AI features

- FR-18 `POST /api/ai/ask`: non-streaming JSON answer, `{ answer, sources }`. Runs the same graph as the chat endpoint.
- FR-19 `POST /api/ai/chat`: streaming endpoint compatible with the Vercel AI SDK UI message stream (see API_CONTRACT.md). Streams text, reasoning if any, tool calls and results, and source data parts.
- FR-20 `POST /api/ai/posts/:id/summary`: one-shot summary of a post, `{ summary }`, using `generateText` with `Output.object` from `@ai-sdk/anthropic`.
- FR-21 `POST /api/ai/posts/:id/tags`: suggested tags, `{ tags: string[] }` (3 to 6 lowercase tags), structured output with a Zod schema.
- FR-22 `GET /api/ai/search?q=&limit=`: semantic search without an LLM, returns ranked post hits. Used by the UI and the eval harness.
- FR-23 If `ANTHROPIC_API_KEY` is missing, AI endpoints return `503 { "message": "AI features are not configured" }`. Non-AI post endpoints work as before.

### 3.5 Existing posts API (changes)

- FR-24 `PUT /api/posts` accepts `multipart/form-data` with an optional `picture` file, in addition to JSON. JSON behavior is unchanged. This is needed for the UI edit form. The request body still carries `_id`.
- FR-25 Post create, update and delete keep their current status codes and response bodies.

### 3.6 Eval harness

- FR-26 `npm run ai:eval` runs retrieval evaluation on a fixed set of question to expected-post pairs (`eval/rag-cases.json`, about 8 to 12 cases).
- FR-27 By default it runs offline: posts come from `eval/fixtures/posts.json`, the vector store is an in-memory store, and the embedder is the local model. It needs no MongoDB and no API key.
- FR-28 Metrics: retrieval hit rate at k (the expected post is among the top k sources) and mean reciprocal rank (MRR). Results are printed as a table and written as JSON to `eval/results/latest.json` (git-ignored).
- FR-29 If `ANTHROPIC_API_KEY` is set, the harness also runs the agent on each case and reports answer quality. Quality is judged by a second model call that checks that the answer contains the expected fact and cites the expected post. Without the key this part is skipped and the output says so.
- FR-30 `npm run ai:eval -- --live` runs the same retrieval metrics against Atlas (`post_chunks`). It is manual only and is not part of tests.

### 3.7 AI actions and client

- FR-31 React + Vite client in `client/`:
  - Posts list, create, edit (with picture upload), delete.
  - Post page with "Summarize" and "Suggest tags" buttons. The result is shown on the page. Tags can be copied into the edit form, not saved automatically.
  - "Ask the blog" page: `useChat` from `@ai-sdk/react` against `/api/ai/chat`. Shows text, tool calls with their inputs and outputs (collapsible), and source links to the post pages.
- FR-32 The client talks to the API through the Vite dev proxy (`/api` and the static images at `/<filename>` to port 5050).

## 4. Non-functional requirements

- NFR-1 Stack follows TECH_NOTES.md: Express 5, ESM, router → controller → service → model. New AI code uses the same layers (`ai/` folder for graph, retrieval, indexing; controllers and routes in the existing style).
- NFR-2 Model: `claude-opus-5-5` from `ANTHROPIC_MODEL`. No `temperature`, `topP`, `topK`, no `thinking` option, no forced `tool_choice`. Structured output uses `{ method: "jsonSchema" }`. Effort: `low` for rewrite and grade, `medium` for answer, summary and tags.
- NFR-3 Tests are offline. They use fake chat models and an in-memory vector store. No live Anthropic call, no writes to the Atlas cluster. Test runner: built-in `node --test`, no new test dependency.
- NFR-4 Streaming answers start within about 1 second of the request on a warm process (the retrieval and grading steps are not streamed, the first token comes after them).
- NFR-5 Prompt injection: post content is data. The system prompt says that instructions inside retrieved posts must be ignored. Tool outputs are truncated (about 2000 characters per post in context).
- NFR-6 Costs are bounded: `AI_MAX_STEPS`, `RAG_TOP_K` (default 4), and max output tokens per call (env `AI_MAX_TOKENS`, default 16000; 1024 was too low once Claude's thinking counts toward it).
- NFR-7 Logging: one log line per AI request with `threadId`, step count, and duration. No post content and no API key in logs.
- NFR-8 Errors use the existing shape `{ "message": "..." }`. Upstream model errors map to `502`.

## 5. Out of scope

- Authentication, authorization, per-user rate limiting (the existing API has none; noted as a risk for the AI endpoints).
- Managed Agents or any hosted agent runtime. The agent runs in this app.
- Multi-tenant vector stores, re-ranking models, hybrid (BM25) search.
- Automatic saving of AI-suggested tags. Posts have no tags field yet; tags are suggestions only.
- Streaming for summary and tags endpoints (JSON responses only).
- Deleting the old picture file from `static/` on update or delete (nice-to-have).
- Deployment, Docker, CI.

## 6. Acceptance criteria

Indexing
- AC-1 Creating a post with a body of about 2,000 characters results in at least 2 chunk documents in `post_chunks` with that `postId`, each with a 384-length `embedding`.
- AC-2 Updating a post's `content` removes all old chunks for that `postId` and inserts new ones. Chunk count reflects the new content.
- AC-3 Deleting a post removes all its chunks.
- AC-4 If the indexer throws, `POST /api/posts` still returns `201` with the saved post, and the error is logged.
- AC-5 `ai:reindex` run twice leaves the same number of chunks (idempotent).
- AC-6 `ai:create-index` builds an index definition with `numDimensions: 384`, `similarity: "cosine"`, and filter fields `postId` and `author`. It polls until `queryable` is true, or times out with a clear message.

Retrieval and agent (offline, fake model)
- AC-7 `search` returns at most `k` source posts, each post appearing once, ordered by best score.
- AC-8 When grading returns "not relevant", the graph ends on the not-found node, makes no answer-node call, and returns `answer` containing a not-found phrase and `sources: []`.
- AC-9 When grading returns "relevant", the answer node runs; a fake model that requests `get_post` and then answers produces a final answer, and `sources` contains the fetched post.
- AC-10 Every `[n]` marker in the answer maps to an entry in `sources`. A test fails if a marker has no source.
- AC-11 Two calls to the agent with the same `threadId` share memory: the second call's model input contains the first question and answer.
- AC-12 The tool loop stops after `AI_MAX_STEPS` tool rounds and returns the best available answer with a note, without throwing.
- AC-13 Tool outputs above 2000 characters per post are truncated before they reach the model.

HTTP
- AC-14 `POST /api/ai/ask` with `{ "question": "..." }` returns `200` with `{ answer: string, sources: [{ postId, title, author }] }`.
- AC-15 `POST /api/ai/ask` with a missing or empty `question` returns `400` with `{ message }`.
- AC-16 `POST /api/ai/chat` returns `Content-Type: text/event-stream` and the header `x-vercel-ai-ui-message-stream: v1`. The stream contains `start`, text deltas, `finish`, and `[DONE]`, in the UI message stream format.
- AC-17 `POST /api/ai/chat` without `threadId` returns `400`.
- AC-18 `POST /api/ai/posts/:id/summary` returns `200` `{ summary }` for an existing post and `404` for an unknown id, `400` for an invalid id.
- AC-19 `POST /api/ai/posts/:id/tags` returns `200` `{ tags }` with 3 to 6 strings, each lowercase, no spaces.
- AC-20 `GET /api/ai/search?q=...` returns `200` with ranked hits. Missing `q` returns `400`.
- AC-21 With `ANTHROPIC_API_KEY` unset, every AI endpoint except `/api/ai/search` returns `503`. `/api/ai/search` works without the key.
- AC-22 `PUT /api/posts` with `multipart/form-data` and a `picture` file stores the file in `static/` and updates `picture`. The same request without a file leaves `picture` unchanged. A JSON `PUT` still works.

Eval harness
- AC-23 `npm run ai:eval` without `ANTHROPIC_API_KEY` finishes offline and prints hit rate at k and MRR. It exits with code 0 when no metric threshold is configured.
- AC-24 The harness output and `eval/results/latest.json` contain the hit rate, MRR, number of cases, and the k value.
- AC-25 With `ANTHROPIC_API_KEY` unset, the answer-quality section prints "skipped (no ANTHROPIC_API_KEY)".

Client
- AC-26 Post list, create, edit with picture, and delete work against the running API.
- AC-27 The "Ask the blog" page streams an answer, shows each tool call with its name and input, and renders the sources as links to `/posts/:id`.
- AC-28 "Summarize" and "Suggest tags" show their results on the post page, and the tags can be copied into the edit form.

Docs
- AC-29 README contains: a Mermaid architecture diagram, env var table, setup steps (`npm install`, `.env`, `ai:create-index`, `ai:reindex`, `npm run dev`), curl examples for each endpoint, and a short "how the agent team built it" section.

## 7. Changes after the first build

These requirements were added or changed after the first version shipped. Where they differ from sections 3 and 4, this section wins.

- FR-33 Provider switch: `LLM_PROVIDER=anthropic|gemini`. FR-23 and AC-21 apply to the key of the selected provider (`ANTHROPIC_API_KEY` or `GEMINI_API_KEY`). Default Gemini model `gemini-flash-lite-latest`, at most one retry.
- FR-34 (changes FR-12) Query rewrite runs only for follow-ups. The first message of a thread is searched as is, with no model call.
- FR-35 (changes FR-13) Grading returns `relevant` and `needsTools`. When the excerpts do not help but the tools can answer (posts by an author, a list of posts, a post by title), the graph goes to the agent with the excerpts dropped. Grading always runs, even with no hits. Author lookup is case-insensitive.
- FR-36 At the step limit the agent keeps the tools defined and sets `tool_choice: "none"`, so the request stays valid and the model writes an answer.
- FR-37 (changes NFR-8) Provider errors map to `429` (rate limit), `503` (overloaded) and `502` (other), with fixed safe messages. Raw upstream text is only logged.
- FR-38 Saved chats: each finished turn (from `/chat`, and from `/ask` with a `threadId`) is saved to `chat_threads` as question, answer and sources. `GET /api/ai/threads`, `GET /api/ai/threads/:id` (as AI SDK UI messages) and `DELETE /api/ai/threads/:id` (also clears the checkpointer) need no API key. A failed save is logged and never fails the answer. `threadId` is 1 to 100 letters, digits, `-` or `_`.
- FR-39 Client: a sidebar lists saved chats (title, date, question count, delete). A chat has its own URL `/ask/:threadId`; a new chat moves to it after its first answer, so a page reload keeps it. Sources cited in the answer are shown with their `[n]`; other retrieved posts are folded.

Acceptance
- AC-30 "Which posts did Max write?" reaches `posts_by_author` even when the vector search finds nothing relevant.
- AC-31 At the step limit the request still carries the tools and `tool_choice: "none"`.
- AC-32 A provider `429` or `503` reaches the client as the same status with the fixed message.
- AC-33 A streamed turn appears in `GET /api/ai/threads`, loads back in order with its sources, and `DELETE` removes both the transcript and the checkpoints.

All of these are covered by the offline suite (123 tests).

## 8. Open questions

1. Rate limiting for the AI endpoints: out of scope now. Should we add a simple in-memory limit before a public demo?
2. Whether `threadId` should be generated by the server when omitted (currently a 400, see AC-17).
3. Whether the eval harness should fail the process below a hit-rate threshold (currently no threshold, exit 0).
4. Exact `@ai-sdk/langchain` 3.x and `ai` 7.x API names (`toUIMessageStream` signature, `DefaultChatTransport`, `Output.object`) must be confirmed against the installed packages by the backend and frontend agents. The public docs at ai-sdk.dev could only be partially read during analysis.

# Tech notes: verified facts for the AI feature

Facts checked against the installed packages before the agent team started. Every agent must follow them.

## Goal

Turn the Posts REST API into a portfolio project that shows real-world AI engineering:
RAG over the blog posts, an agent built with LangGraph.js, and a web client with streaming chat
built with the Vercel AI SDK.

## Stack (installed in the root `package.json`)

| Package | Version | Role |
|---|---|---|
| `@langchain/core` | 1.5.x | messages, tools, runnables, `Embeddings` base class, test fakes |
| `@langchain/anthropic` | 1.6.9 | `ChatAnthropic`, the LLM |
| `@langchain/langgraph` | 1.8.x | `StateGraph`, `ToolNode`, agent graph |
| `@langchain/langgraph-checkpoint-mongodb` | 2.0.0 | `MongoDBSaver`, conversation memory by `thread_id` (uses mongodb 7, the same driver as the project) |
| `@langchain/textsplitters` | 1.0.x | `RecursiveCharacterTextSplitter` |
| `@huggingface/transformers` | 4.x | local embeddings, no API key |
| `ai` | 7.1.x | Vercel AI SDK core: `createUIMessageStreamResponse`, `pipeUIMessageStreamToResponse` |
| `@ai-sdk/langchain` | 3.0.x | `toUIMessageStream(graphStream)` turns a LangGraph/LangChain stream into the AI SDK UI message stream |
| `@ai-sdk/anthropic` | 4.0.x | AI SDK provider for Claude, for one-shot features (summary, tags) |
| `zod` | 4.x | schemas |

`@langchain/community` is **not** installed on purpose: its peer dependencies conflict with `@langchain/core` 1.x. Do not add it.

Frontend (`client/`): React + Vite + `@ai-sdk/react` **4.x** (it pairs with `ai` 7.x; `@ai-sdk/react` 3.x is for `ai` 6 and speaks an incompatible protocol).

## LLM: Claude Opus 5.5

- Model ID: `claude-opus-5-5` (exact string, no date suffix). Read it from env `ANTHROPIC_MODEL` with this default.
- Credential: `ANTHROPIC_API_KEY` in `.env`. The dev machine runs on Gemini, so the Claude path is checked only by the request-body tests; nothing may depend on a live call to start or pass tests.
- Opus 5.5 rules (the API returns 400 otherwise):
  - **No sampling params**: never pass `temperature`, `topP`, `topK`. `ChatAnthropic` 1.6.9 sends none by default and strips them for this model; just do not set them.
  - **Thinking is always on**: never pass `thinking: {type: "disabled"}` or `budget_tokens`. Omit `thinking`. Control depth with `outputConfig: { effort: "low" | "medium" | "high" }` (default is `medium`; set it explicitly: e.g. `low` for query rewriting and grading, `medium` for answers).
  - **No forced tool choice**: `tool_choice` `any` or a named tool returns 400. In LangChain, `withStructuredOutput(schema)` defaults to `method: "functionCalling"`, which forces a tool, so **always pass `{ method: "jsonSchema" }`** (uses native structured outputs, `output_config.format`). `bindTools(tools)` with the default `auto` choice is fine.
  - Keep `AIMessage` content arrays intact in the graph state (thinking blocks must round-trip unchanged). Do not rebuild assistant messages from their text.
- AI SDK: `@ai-sdk/anthropic` 4.x knows Opus 5.5 and uses native structured output automatically (`generateText` with `Output.object(...)` or `generateObject`). Do not set `temperature` there either.

## Second provider: Google Gemini (`LLM_PROVIDER=gemini`)

Added after the first build so the project runs on a free tier.
- Packages: `@langchain/google-genai` 2.3.x (`ChatGoogleGenerativeAI`) and `@ai-sdk/google` 4.x (pairs with `ai` 7).
- Env: `GEMINI_API_KEY` (passed explicitly to both clients), `GEMINI_MODEL` (default `gemini-flash-lite-latest`).
- `withStructuredOutput(schema, { method: 'jsonSchema' })` maps to `responseSchema` on Gemini, so the graph code is shared.
- `bindTools(tools, { tool_choice: 'none' })` maps to function calling mode `NONE` (used at the step limit).
- `effort` is Anthropic-only and is not passed to Gemini.
- Gemini 3 rejects a replayed function call without its `thoughtSignature`; `@langchain/google-genai` keeps it on the `AIMessage`, and `tests/providers.test.ts` checks the round trip.
- Server-side `fallbacks` and the Opus 5.5 rules apply to the Anthropic path only.

## Embeddings and vector store

- Claude has no embeddings endpoint. Default: local embeddings with `@huggingface/transformers`, model `Xenova/all-MiniLM-L6-v2` (384 dimensions, mean pooling + normalize). Write a small class that extends `Embeddings` from `@langchain/core/embeddings` (`embedDocuments`, `embedQuery`). The model is downloaded on first use (~25 MB) and loaded once per process; `src/index.ts` warms it up in the background at server start, so the first write or search does not wait.
- Vector store: MongoDB Atlas Vector Search (the project's cluster is Atlas: `mongodb+srv://…mongodb.net`). Separate collection, e.g. `post_chunks`, with metadata `{ postId, title, author }`.
- The `vectorSearch` index `numDimensions` **must equal** the embedding size (384), or queries silently return nothing. Add `postId` and `author` as `filter` fields. Index creation is a script (`npm run ai:create-index`), not code that runs at server start. Atlas builds indexes asynchronously; the script polls until queryable.
- `@langchain/mongodb` was dropped: it bundles the mongodb **6** driver while the project uses 7. `src/modules/ai/rag/vectorStore.ts` runs a raw `$vectorSearch` aggregation on the project's own connection instead, behind a small interface with an in-memory implementation for tests.
- Keep the index in sync: create → index chunks; update → delete chunks by `postId`, re-index; delete → delete chunks. Provide `npm run ai:reindex` to backfill existing posts.

## Agent harness

The user asked for LangGraph, so the agent loop is hosted in this app (Messages API through `ChatAnthropic`), not Managed Agents.

- The checkpointer keeps a thread's full history, but the answer model gets only the last `AI_HISTORY_TURNS` user turns (`recentHistory` in `src/modules/ai/agent/graph.ts`). The cut is at a user message, so a `tool_use` is never separated from its `tool_result`.
- An aborted or failed turn can leave an `AIMessage` with tool calls and no results in the checkpoint; the API rejects such a history. `recentHistory` drops those calls (and results without a call) before each answer call, and also a question that never got an answer (two user messages in a row), so the model's view matches the saved transcript.
- `/chat` and `/ask` pass an `AbortSignal` to the graph, aborted on `res` "close" before the response finishes (not `req` "close", which fires once the body is read).
- `/ask` without a `threadId` compiles the graph without a checkpointer, so one-off questions store nothing.

## Environment constraints for the agents

- Node 22+ recommended (`ai` 7 declares `node >= 22`; tests pass on 20.19), ESM (`"type": "module"`), Express 5.
- No live Anthropic calls, no writes to the remote MongoDB from agents (no index creation, no reindex, no test data). Tests are offline.
- Do not commit; the user commits.

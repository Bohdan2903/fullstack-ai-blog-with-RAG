# Project rules for Claude and the agents in .claude/agents

## Never spend LLM API quota during checks

The Gemini key in `.env` is the same free-tier key the live demo (https://bohdan29-blog.duckdns.org) uses. A used-up quota breaks the demo's AI chat until it resets.

- Do not call a model while testing, verifying or debugging unless the user asks for that specific call. `npm test` is offline and free.
- `npm run ai:eval` makes no LLM calls; never add `--llm` on your own.
- Anything that loads `.env` (`npm run dev`, `node --env-file=.env ...`, `npm run ai:*`) runs with the keys blanked: `GEMINI_API_KEY= ANTHROPIC_API_KEY= <command>`. An empty variable overrides `.env`. To exercise the AI routes end to end, use a fake key (`GEMINI_API_KEY=invalid-local-check`): the provider rejects it, nothing is spent.
- Do not call `/api/ai/ask`, `/api/ai/chat`, `/summary` or `/tags` on a local or the live server unless asked. `/api/health`, `/api/posts` and `/api/ai/search` (local embeddings) are free.
- Note that a local server with `.env` shares the production MongoDB, including the `ai_usage` daily counter.

## Code

- Node 22.18+ runs the TypeScript directly: imports name `.ts` files, no enums, namespaces or constructor parameter properties. `npm run typecheck` and `npm test` must pass.
- Feature modules live in `src/modules/<feature>/` (`<feature>.routes.ts`, `.controller.ts`, `.service.ts`), mounted in `src/routes.ts`.

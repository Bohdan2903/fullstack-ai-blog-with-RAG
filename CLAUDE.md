# Project rules for Claude and the agents in .claude/agents

## Never spend LLM API quota during checks

The Gemini key in `.env` is the same free-tier key the live demo (https://bohdan29-blog.duckdns.org) uses. A used-up quota breaks the demo's AI chat until it resets.

- Do not call a model while testing, verifying or debugging unless the user asks for that specific call. `npm test` is offline and free. `npm run e2e` is free too: it starts the API with the keys blanked and answers the AI endpoints with a stub inside the browser (`e2e/README.md`); it needs a local MongoDB, not the production one.
- `npm run ai:eval` makes no LLM calls; never add `--llm` on your own.
- Anything that loads `.env` (`npm run dev`, `node --env-file=.env ...`, `npm run ai:*`) runs with the keys blanked: `GEMINI_API_KEY= ANTHROPIC_API_KEY= <command>`. An empty variable overrides `.env`. To exercise the AI routes end to end, use a fake key (`GEMINI_API_KEY=invalid-local-check`): the provider rejects it, nothing is spent.
- Do not call `/api/ai/ask`, `/api/ai/chat`, `/summary` or `/tags` on a local or the live server unless asked. `/api/health`, `/api/posts` and `/api/ai/search` (local embeddings) are free.
- Note that a local server with `.env` shares the production MongoDB, including the `ai_usage` daily counter.

## Never send real mail or use real Google sign-in during checks

Sign-up, resend-verification and forgot-password send mail from the SMTP account in `.env` (Gmail). Test addresses bounce, and bounces and spam reports hurt the sender's reputation. Google sign-in uses the real OAuth client.

- Anything that loads `.env` also runs with mail and Google blanked: `SMTP_USER= SMTP_PASS= GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET=` next to the blanked AI keys. Without SMTP a dev server prints the mail (with its link) to the console, which is all a check needs. `npm test` uses a memory mailer and a fake Google and is free.
- Do not call `/api/auth/register`, `/resend-verification` or `/forgot-password` on the live server, and do not start a Google sign-in there, unless the user asks for that specific call.
- A local server with `DATABASE_URL` from `.env` would write users to the production PostgreSQL: leave `DATABASE_URL` empty (`DATABASE_URL=`) so it uses the local PGlite.
- Never read `.env.prod` (production secrets) and never run `npm run env:push`, `gh secret set` or the Deploy workflow unless the user asks for that specific action: they change production. Test with fixture files and the fakes in `tests/prod-env.test.ts`.
- Never set `FILE_STORAGE=s3` locally: with the `pet` AWS profile on this Mac a local server would write to and delete from the production pictures bucket. Tests use a fake S3 client.

## Code

- Before writing code, read `docs/agents/CODE_STYLE.md` and the guide for the side you are on (`docs/agents/BACKEND_GUIDE.md`, `docs/agents/FRONTEND_GUIDE.md`). `docs/agents/README.md` has the loop and its gates; `docs/agents/REVIEW_CHECKLIST.md` is what a review goes through. New code must be indistinguishable from the file next to it: names written out in full, a short block comment at the top of each file, short comments only at the decisions, races and limits.
- Node 22.18+ runs the TypeScript directly: imports name `.ts` files, no enums, namespaces or constructor parameter properties. `npm run typecheck` and `npm test` must pass.
- Feature modules live in `src/modules/<feature>/` (`<feature>.routes.ts`, `.controller.ts`, `.service.ts`), mounted in `src/routes.ts`.

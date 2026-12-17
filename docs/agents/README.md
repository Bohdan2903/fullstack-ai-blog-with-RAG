# Working on this project with agents

Five agents (`.claude/agents/`) take a feature from an idea to reviewed code. This folder is what
they read before they write anything, so that work done by different agents, on different days,
comes out looking like one person wrote it.

| Document | Who must read it |
|---|---|
| [CODE_STYLE.md](CODE_STYLE.md) | everyone, always |
| [BACKEND_GUIDE.md](BACKEND_GUIDE.md) | analyst, backend, tester, reviewer |
| [FRONTEND_GUIDE.md](FRONTEND_GUIDE.md) | analyst, frontend, tester, reviewer |
| [REVIEW_CHECKLIST.md](REVIEW_CHECKLIST.md) | reviewer, and anyone before handing work on |
| [../ai/TECH_NOTES.md](../ai/TECH_NOTES.md) | everyone: verified facts about the installed packages |
| [../../CLAUDE.md](../../CLAUDE.md) | everyone: what must never be called during a check |

## The loop

```
analyst ──► backend ──┐
            frontend ─┴──► tester ──► reviewer ──► you commit
   ▲                                      │
   └──────── spec was wrong ◄─────────────┘
```

Each step has one input it must not invent around, and one output the next step builds on.

### 1. Analyst — before any code exists

Reads the codebase, `TECH_NOTES.md` and this folder. Writes, in `docs/ai/`:

- `REQUIREMENTS.md` — goal, user stories, functional and non-functional requirements, out of
  scope, numbered acceptance criteria (AC-1, AC-2, …) that a test can check.
- `API_CONTRACT.md` — every endpoint (method, path, request body, response shape, status codes,
  streaming protocol), every new environment variable, the data model (collections, indexes,
  metadata fields).
- `ARCHITECTURE.md` — modules and responsibilities, the data flow as a Mermaid diagram, the
  LangGraph graph (nodes, edges, state).

**Gate:** every acceptance criterion is checkable by a test, and the contract is exact enough that
backend and frontend never have to guess. A criterion like "the answer is good" is not a
criterion; "the answer cites at least one post, or says it found none" is.

### 2. Backend and frontend — in parallel, from the same contract

They do not talk to each other; they both build against `API_CONTRACT.md`. If the contract is
wrong or incomplete, the fix is to go back to the analyst and change the contract, never to agree
on something undocumented.

- Backend owns `src/`, `scripts/`, `tests/`. Never `client/`.
- Frontend owns `client/`. Never anything outside it.

**Gate:** `npm run typecheck` passes; `npm run build` in `client/` passes; every new environment
variable is in `.env.example` with a placeholder.

### 3. Tester — against the acceptance criteria

Writes `node:test` suites that prove the acceptance criteria, runs the whole suite and the client
build, and adds a browser spec in `e2e/` when the feature changes a path a visitor takes.

A test that fails because the application is wrong stays, and the bug is reported with
`file:line`. Only trivial testability problems may be fixed in application code.

**Gate:** `npm test` passes with the exact counts reported, `npm run build` in `client/` passes,
and `npm run e2e` passes if a spec was added or touched.

### 4. Reviewer — last, and never edits

Reviews the whole working tree against the requirements, the contract, `TECH_NOTES.md` and
[REVIEW_CHECKLIST.md](REVIEW_CHECKLIST.md). Returns findings ranked most severe first, each with
`file:line`, a concrete failure scenario and the fix. Says plainly when something is fine.

**Gate:** no unresolved finding of severity "bug" or "security". Anything else is either fixed or
written into `docs/IMPROVEMENT_PLAN.md` with a reason.

## Rules that outrank everything else

These come from `CLAUDE.md` and are not negotiable, because breaking them costs real money or
breaks the live demo at <https://bohdan29-blog.duckdns.org>:

- **Never call a model to check your work.** `npm test`, `npm run ai:eval` and `npm run e2e` are
  offline and free. Anything that loads `.env` runs with the keys blanked:
  `GEMINI_API_KEY= ANTHROPIC_API_KEY= <command>`.
- **Never send mail and never use the real Google sign-in.** Blank `SMTP_USER`, `SMTP_PASS`,
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` the same way.
- **Never write to the production databases.** Leave `DATABASE_URL` empty so PGlite is used; do not
  run index creation or reindex against the remote MongoDB - write the script, the user runs it.
- **Never read `.env.prod`**, and never run `npm run env:push`, `gh secret set` or the Deploy
  workflow.
- **Never commit.** The user commits.

## Definition of done

A feature is done when all of these are true:

- [ ] Every acceptance criterion in `REQUIREMENTS.md` has a test that would fail without the change.
- [ ] `npm run typecheck`, `npm test` and `npm run build` (in `client/`) pass.
- [ ] A changed user-visible path has a spec in `e2e/`, or a line saying why it does not need one.
- [ ] `API_CONTRACT.md` matches what the code actually sends and accepts.
- [ ] New environment variables are in `.env.example`, and in `scripts/lib/prodEnv.ts` if production
      needs them.
- [ ] Operational changes (a new collection, index, script or deploy step) are in
      `docs/RUNBOOK_DEPLOY.md` or the relevant guide.
- [ ] The reviewer's findings are fixed or recorded.
- [ ] The code reads like the file next to it: see [CODE_STYLE.md](CODE_STYLE.md).

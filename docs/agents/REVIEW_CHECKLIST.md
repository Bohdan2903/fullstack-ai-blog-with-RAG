# Review checklist

For the reviewer, and for anyone before they hand work on. Review the working tree - `git status`,
`git diff`, and the untracked files - against `docs/ai/REQUIREMENTS.md`,
`docs/ai/API_CONTRACT.md`, `docs/ai/TECH_NOTES.md` and this folder.

Report findings **ranked most severe first**, each with `file:line`, a concrete failure scenario
("a user who edits a post twice in the same second ends up with …"), and the fix. Say plainly when
something is fine - a review that invents findings is worse than a short one.

Severities: **bug** (wrong behaviour), **security**, **contract** (backend and frontend disagree),
**style** (does not match the surrounding code), **note** (fine, worth knowing).

## 1. Does it do what was asked

- [ ] Every acceptance criterion in `REQUIREMENTS.md` is implemented, and a test would fail
      without the change.
- [ ] Nothing was built that was not asked for, and nothing in scope was quietly dropped.
- [ ] `API_CONTRACT.md` matches the code on both sides: path, method, body, response shape, status
      codes, and the streaming protocol.
- [ ] The client's `types.ts` matches the contract it mirrors.

## 2. Correctness

- [ ] Error paths: what happens when the database is down, the provider answers 429, the upload is
      refused, the id does not exist, the user is not the owner.
- [ ] Edge cases: empty list, first page and a page past the end, a post with no tags, a legacy
      post with no `authorId`, a thread with no turns.
- [ ] Nothing is awaited that should not be, and nothing is left un-awaited that should be. A
      floating promise that can reject crashes the process.
- [ ] Background work: can it run twice? What does a crash in the middle leave behind? Is there a
      way to repair it, and is it named in a log line?
- [ ] Concurrency: two writes to the same record at once, two tabs refreshing a token, a job
      claimed by a worker that died.

## 3. Security

- [ ] No secret in code, in a log line or in an error message reaching the client.
- [ ] Post content never reaches the model as instructions; it stays inside a delimited context
      block.
- [ ] Filtering and ownership use ids, never display names.
- [ ] Input is bounded: body size, string lengths, list lengths, page size, upload size.
- [ ] Only whitelisted fields reach the database; an operator or `_id` in a body cannot be written.
- [ ] A refused request leaves nothing behind - no file in `static/`, no half-written record.
- [ ] A new route has the right guards in the right order, and the order does not let a refused
      request consume a quota.
- [ ] Uploads are re-encoded, and their type comes from the bytes, not from the client's header.

## 4. The AI stack

From `docs/ai/TECH_NOTES.md`; each of these returns a 400 or silently breaks retrieval:

- [ ] No `temperature`, `topP` or `topK` anywhere on the Anthropic path.
- [ ] No `thinking` option, enabled or disabled.
- [ ] No forced `tool_choice`; `withStructuredOutput` always passes `{ method: 'jsonSchema' }`.
- [ ] `AIMessage` content arrays are passed through unchanged, not rebuilt from text.
- [ ] The model id comes from configuration with the documented default.
- [ ] The vector index `numDimensions` equals the embedding size (384). A mismatch returns nothing,
      quietly.
- [ ] The index is kept in sync on create, update and delete, and a re-run is safe.
- [ ] `@langchain/community` has not been added.

## 5. Operations

- [ ] A new environment variable is in `.env.example`, and in `scripts/lib/prodEnv.ts` if
      production needs it.
- [ ] A new collection has its indexes created at start-up, next to the others in `src/index.ts`.
- [ ] A migration is additive, or the release is split so the previous image can still read the
      schema - a rollback does not revert migrations (`docs/RUNBOOK_DEPLOY.md`).
- [ ] A new operational step is in the runbook or the relevant guide.
- [ ] Nothing in the change can call a model, send mail or write to a production database during a
      check (`CLAUDE.md`).

## 6. Tests

- [ ] A test exists for each acceptance criterion, and it would fail without the change.
- [ ] No test passes without testing anything: an assertion on a value the code never produces, a
      mock asserted against itself, a `try/catch` that swallows the failure.
- [ ] Tests are offline: no network, no remote MongoDB, no model download.
- [ ] Background work is awaited deterministically, not slept on.
- [ ] A changed visitor-facing path has an `e2e/` spec, or a stated reason why not.
- [ ] A browser spec stubs anything that would call a model.

## 7. Style

- [ ] The code reads like the file next to it: layering, naming, comment density.
- [ ] No abbreviated identifiers (`idx`, `prevPic`, `chkLW`).
- [ ] Each new file opens with a short block comment saying what it is for.
- [ ] Short comments at the decisions, races, limits and workarounds - and nowhere else.
- [ ] No enums, namespaces or constructor parameter properties; imports name `.ts` files.
- [ ] No leftover `console.log`, commented-out code, or `TODO` without a plan entry.

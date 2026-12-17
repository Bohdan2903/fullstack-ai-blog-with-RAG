# Code style

The rule behind every rule here: **new code must be indistinguishable from the file next to it.**
Before writing, open the nearest existing file of the same kind and match it.

## Names

Write words out. The codebase has no abbreviated identifiers, and new ones must not introduce any.

| Write | Not |
|---|---|
| `enqueuePostIndexing` | `enqueueIdx`, `queuePost` |
| `unverifiedPostsPerDay` | `unvPostsPD`, `limit2` |
| `previousPicture` | `prevPic`, `oldP` |
| `claimedIndexJob` | `job2`, `j` |
| `checkLimitedWriter` | `chkLW` |

Established short names that are not abbreviations of this codebase's own words are fine where the
surrounding code already uses them: `id`, `url`, `db`, `req`, `res`, `next`, `err`, `i` in a loop,
and a one-letter parameter inside a one-line callback (`posts.map((p) => p.title)`).

Conventions already in use, which new code follows:

- `createX(...)` for a factory that returns an object of behaviour: `createIndexer`,
  `createChatModel`, `createRateLimit`.
- `MemoryX` and `MongoX` for the two implementations of an interface `X`: `MemoryVectorStore` /
  `AtlasVectorStore`, `MemoryCounterStore` / `MongoCounterStore`, `MemoryIndexJobStore` /
  `MongoIndexJobStore`. Tests use the memory one; nothing in a test may need a server.
- `isX` / `hasX` / `canX` for booleans: `isLimited`, `canEdit`, `isAiConfigured`.
- `getConfig()` reads environment variables **at call time**, never at import time, so a test can
  change them.
- Constants that are tuning knobs go at the top of the file in `SCREAMING_SNAKE_CASE`, with the
  unit in the name when it is not obvious: `RETRY_BASE_MS`, `STALE_RUNNING_MS`, `MAX_ATTEMPTS`.

## Comments

Comments explain **why**, and what a reader would get wrong. They never restate the code.

- **Every file opens with a short block comment**: what this file is for, and the one or two
  decisions a reader needs in order to not misread it. Look at
  `src/modules/posts/indexQueue.ts`, `src/shared/http/counterStore.ts` or
  `src/modules/ai/repos/threadsRepo.ts` for the length and the tone.
- **Short comments at the important parts only.** A non-obvious branch, a race, an ordering that
  matters, a limit, a workaround, a security rule. Two or three lines, not a paragraph.
- **Reference the thing you are talking about**: a requirement id (`FR-6`, `AC-2`), a file path
  (`auth/access.ts`), a document (`docs/ai/TECH_NOTES.md`), or the command that fixes it
  (`npm run ai:reindex`).
- **No comment where the code says it already.** `// increment the counter` above `count += 1` is
  noise; delete it.
- English, full sentences, ending in a full stop. Plain words over jargon.

Good, from the codebase:

```ts
// Delete-then-insert keeps the chunk count in sync with the new content (AC-2). The new chunks are
// embedded first, so a failed embedding leaves the old chunks searchable instead of none.
async function reindexPost(post: PostLike) {
```

```ts
// A broken store must not lock everyone out: the hit is allowed (count 0) and the error logged.
```

Bad:

```ts
// This function reindexes a post.          <- restates the name
// TODO: maybe refactor later               <- says nothing; either do it or put it in the plan
// eslint-disable-next-line                 <- without a reason next to it
```

## TypeScript

Node 22.18+ runs the TypeScript directly by stripping types. That constrains the syntax:

- Imports name the real file: `import { getConfig } from '../config.ts';` - with the `.ts`.
- **No enums, no namespaces, no constructor parameter properties.** Use a union of string literals
  and a `const` array instead of an enum: see `PROVIDERS` in `src/modules/ai/config.ts`.
- Type-only imports are written `import type { X } from '...'` (`verbatimModuleSyntax`).
- `npm run typecheck` is what enforces types; it must pass. The compiler runs with `strict`,
  `noUncheckedIndexedAccess` and `noImplicitOverride`, so `array[i]` is `T | undefined` and you
  handle it rather than asserting it away.
- `interface` for object shapes, `type` for unions and aliases.
- `any` is a last resort, never silent: one cast, on its own line, with a comment saying why the
  types cannot line up. `mockModel` in `tests/fakes.ts` is the example - one cast, explained.
- Exported functions and public interfaces get explicit return types when the inferred one would
  not be obvious to a reader.

## Modules and layering

```
src/modules/<feature>/
  <feature>.routes.ts      paths, middleware order, nothing else
  <feature>.controller.ts  reads the request, calls the service, shapes the response
  <feature>.service.ts     the rules; knows nothing about req/res
  <feature>.schemas.ts     zod validation of the request body
  <feature>.model.ts       the Mongoose schema
src/shared/                HTTP errors, rate limits, mail, storage - used by several features
```

A route is mounted in `src/routes.ts`. A controller never contains a rule, and a service never
touches `req` or `res`. Details per side: [BACKEND_GUIDE.md](BACKEND_GUIDE.md),
[FRONTEND_GUIDE.md](FRONTEND_GUIDE.md).

## Errors

- Throw `HttpError(status, message)` from a service; the shared `errorHandler` turns it into the
  response. Do not write a second error handler.
- A message that reaches a user says what to do about it and leaks nothing: compare
  `'You can only change your own posts'` with a raw driver error.
- Log with a tag that says which subsystem spoke: `[ai-index]`, `[limits]`, `[ai]`. One line, with
  the identifier that lets someone find the record.

## Formatting

There is no formatter in the repository, so match what is there: two-space indentation, single
quotes, semicolons, trailing commas in multi-line literals, and lines up to about 120 columns.
Prefer an early `return` over a nested `if`. Keep a function short enough to read without
scrolling; when it will not fit, the usual fix is to name the inner step as its own function, the
way `prepare` sits inside `createIndexer`.

## Tests

- `node:test` plus `node:assert/strict`. `describe` groups a behaviour, `test` names the behaviour
  in a sentence: `test('an indexer failure does not change the write responses; the error is logged')`.
- Offline and free: fakes from `tests/fakes.ts`, memory implementations, no network, no MongoDB,
  no model download.
- An assertion carries a message when the failure would otherwise be cryptic:
  `assert.equal(chunks.length, 1, 'the post is indexed after the retry')`.
- The file opens with a comment saying what it covers and what is stubbed.

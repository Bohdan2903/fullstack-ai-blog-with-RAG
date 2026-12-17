# Backend guide

Everything in `src/`, `scripts/` and `tests/`. Read [CODE_STYLE.md](CODE_STYLE.md) first; this
document is what is specific to the server.

## The map

```
src/
  index.ts                 start-up: connect, install stores, start the worker, listen, shut down
  app.ts                   express app: parsers, static files, routes, error handler
  routes.ts                mounts every feature router under /api
  config/paths.ts          where uploads live
  modules/
    posts/                 posts CRUD, pictures, tags, the RAG index queue
    auth/                  users, sessions, Google sign-in, mail, access rules
    admin/                 admin-only reads
    ai/
      ai.routes|controller|service.ts
      config.ts            every AI setting, read from env at call time
      container.ts         the injection seam: getAiDeps() / setAiDeps()
      types.ts             the shared shapes and every storage interface
      rag/                 chunking, embeddings, vector store, indexer, retriever
      agent/               the LangGraph graph, models, prompts, tools, the UI stream
      repos/               posts, chat threads, daily usage
  shared/
    http/                  HttpError, errorHandler, rate limits, counter store
    mail/                  the mailer (memory implementation for tests)
    storage/               local disk and S3 file storage behind one interface
```

## Layering

`routes → controller → service → model`. Keep each layer doing only its job:

- **routes**: the path, the middleware and their order. The order is a security decision and gets a
  comment when it is not obvious - see `src/modules/ai/ai.routes.ts`, where the guards run
  cheapest first so a refused request does not use up a daily quota.
- **controller**: validates the shape of the request (via `<feature>.schemas.ts` and the shared
  `validate` middleware), calls the service, sends the response. No rules here.
- **service**: the rules. It throws `HttpError`; it never sees `req` or `res`. This is where a test
  can reach the behaviour without HTTP.
- **model**: the Mongoose schema and its indexes.

## Dependency injection

Nothing heavy is constructed at import time. Everything the AI module needs comes from
`getAiDeps()` in `src/modules/ai/container.ts`, whose properties are getters, so a test that
overrides only the indexer never opens a MongoDB connection.

When you add a dependency that talks to the outside world:

1. Put its interface in `src/modules/ai/types.ts` (or next to the feature if it is not AI).
2. Write the production implementation **and** a memory implementation in the same file.
3. Add it to `AiDeps` as a getter with a lazy default.
4. Tests pass it through `startApp({ ... })` in `tests/fakes.ts`.

The same pattern outside the AI module: `CounterStore` (`shared/http/counterStore.ts`),
`IndexJobStore` (`modules/posts/indexJobStore.ts`), `Mailer`, `FileStorage`. Each has a memory
implementation, a production implementation, and an installer that `src/index.ts` calls once.

## Configuration

- Read environment variables through a function that runs at call time, never at import time:
  `getConfig()` for the AI module, small helpers like `unverifiedPostsPerDay()` elsewhere.
- Every setting has a default that makes a development machine work without it.
- `0` turns a limit off, and the comment next to it says so.
- Every new variable goes into `.env.example` with a placeholder and a one-line comment, and into
  `scripts/lib/prodEnv.ts` if production needs it.
- Secrets never appear in code, in a log line or in an error message.

## Failure rules

- **A failure in a secondary concern must not fail the primary write.** Indexing a post can fail
  without the post write failing (FR-6); the counter store can be down without locking everyone
  out. Catch it, log it with its subsystem tag, and leave a way to repair it.
- **A missing API key is a clear 503 on the AI routes**, never a crash and never a 500. The posts
  CRUD keeps working without it.
- **An upstream error is classified before it is shown.** `src/modules/ai/errors.ts` decides what
  the user sees; a provider's raw message never reaches the client.
- Every background task logs the identifier that lets someone find the record, and names the
  command that repairs the state (`npm run ai:reindex`).

## The RAG index queue

`src/modules/posts/indexQueue.ts` and `indexJobStore.ts`. The properties below are what the design
is for, so do not change one without checking the others:

- The job is written to MongoDB **before** the write is answered. A crash between the post write
  and the indexing leaves a job, not a stale index.
- **The job id is the post id.** Repeated edits of one post collapse into one run; an edit that
  arrives while a run is in progress is marked and re-run afterwards with the newer content.
- **Every job replaces the post's chunks** (delete by post id, then insert). That is what makes a
  second run after a crash or a retry a no-op instead of duplicated chunks.
- A failure is retried with a growing delay, five times, then the job is left out of the queue and
  logged loudly.
- Jobs left marked running by a process that died are put back at start-up.

If you add work that has to survive a restart, use this queue's shape rather than a new mechanism:
a document per unit of work, keyed so repeats collapse, an operation that converges rather than
increments, and a claim that another worker cannot take.

## Security rules that are easy to break

- **Post content is data, never instructions.** It reaches the model inside a clearly delimited
  context block; prompts live in `src/modules/ai/agent/prompts.ts`. Never interpolate a post into
  a system prompt.
- **Filter by id, not by name.** The RAG filters by `authorId`; display names are neither unique
  nor protected. A thread's key is `<userId>:<threadId>` for the same reason.
- **Validate before anything is stored.** A refused request must leave no file in `static/`: the
  permission and limit checks run before the upload is saved (`posts.service.ts`).
- **Only whitelisted fields reach the database.** The schemas cut the body down to the writable
  fields, so an operator (`$set`, `$where`) or an `_id` in the body can never be written.
- Uploads are re-encoded with `sharp`: the file's own bytes decide its type, and EXIF is dropped.

## The LLM rules

`docs/ai/TECH_NOTES.md` is authoritative and was verified against the installed packages. The ones
that return a 400 if broken, for Claude Opus 5.5:

- No `temperature`, `topP` or `topK`.
- No `thinking` option, enabled or disabled. Depth is `outputConfig: { effort }`.
- No forced tool choice. `withStructuredOutput(schema, { method: 'jsonSchema' })` **always** - the
  default `functionCalling` forces a tool and fails.
- `AIMessage` content arrays round-trip unchanged; never rebuild an assistant message from its text.

## Scripts

`scripts/*.ts`, run with `node --env-file-if-exists=.env`. A script that writes to a remote
database is written by an agent and **run by the user**: index creation, reindex, making an admin,
pushing environment variables. Say so at the end of your work instead of running it.

## Tests you are expected to make possible

You do not write the test suite, but the code must let the tester do this without a network:

- Swap the model, the embeddings, the vector store and every repository for a fake.
- Start the app on a random port with those fakes (`startApp` in `tests/fakes.ts`).
- Stub a Mongoose static rather than run a database (`mockModel`, `fakeQuery`, `fakeMongoDoc`).
- Wait for background work deterministically (`drainIndexing`), instead of sleeping.

Check your own work at least with `npm run typecheck` and by importing the modules you changed.

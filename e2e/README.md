# Browser tests

Playwright drives a real browser through the paths a visitor actually takes:

| File | What it covers |
|---|---|
| `posts.spec.ts` | sign-up, login, writing a post, and what a second account may do with it (UI and API) |
| `ask.spec.ts` | asking a question, the answer with its sources, and opening the saved chat again |
| `voice.spec.ts` | recording a voice message (Chromium's fake microphone), what was heard, and the saved voice turn |

`helpers.ts` holds the steps every spec repeats; `aiStub.ts` answers the AI endpoints inside the
browser.

## What is real and what is stubbed

Real: the Express API, MongoDB, PGlite (users and refresh tokens), the React client built by Vite,
sign-up, login, the posts CRUD and its permission rules.

Stubbed, in the browser with `page.route`: `POST /api/ai/chat`, `GET /api/ai/threads` and
`GET|DELETE /api/ai/threads/:id`. The stub speaks the same shapes as the server - the AI SDK UI
message stream from `src/modules/ai/agent/stream.ts`, and the thread shapes from
`docs/ai/API_CONTRACT.md`. Two reasons:

- **No quota is spent and no mailbox is touched.** `playwright.config.ts` starts the API with
  `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `SMTP_*` and the Google client blanked, so even a bug
  cannot reach a provider (see the rules in `CLAUDE.md`).
- **CI does not depend on what a model answers.** The assertions are about the UI: the answer is
  shown, the citation links to the right post, the chat is in the sidebar and can be reopened.

The cost of that choice: the backend's own chat path is not covered here. It is covered offline by
`tests/chat-stream.test.ts`, `tests/voice.test.ts` and `tests/agent.test.ts`, which run the real graph against scripted
models.

## Running them

Needs a MongoDB on `mongodb://127.0.0.1:27017`. PostgreSQL is **not** needed: `DATABASE_URL` is
left empty, so users go to PGlite under `.data/e2e-pglite`.

```bash
docker run -d --rm -p 27017:27017 --name mongo-e2e mongo:8   # once, if nothing is listening
npm run e2e:install                                          # once: downloads Chromium
npm run e2e
```

Useful flags:

```bash
npm run e2e -- --headed            # watch it click
npm run e2e -- --ui                # the Playwright UI, for writing new specs
npm run e2e -- --debug             # step through
npm run e2e -- posts.spec.ts       # one file
```

Playwright starts the API on port 5051 and the Vite dev server on 5174, so a `npm run dev` you
already have open on 5050/5173 is left alone. Override with `E2E_API_PORT`, `E2E_CLIENT_PORT` and
`E2E_DB_URL`.

In CI the `e2e` job of `.github/workflows/ci.yml` runs them with a `mongo:8` service container,
after the unit tests and the client build have passed. A failed run uploads `playwright-report`
as an artifact, with a trace of the retry.

## Writing a new spec

- Each test signs up its own accounts (`newUser` in `helpers.ts`): never reuse data another test
  wrote, and never assume an empty database.
- Prefer what the user sees - roles, labels, visible text - over CSS classes, except for the few
  containers the specs already use (`.bubble`, `.thread-list`, `.post-page`).
- If a path calls a model, stub it. A spec that would spend quota does not belong here.

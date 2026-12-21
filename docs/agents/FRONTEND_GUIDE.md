# Frontend guide

Everything in `client/`, and nothing outside it. Read [CODE_STYLE.md](CODE_STYLE.md) first; this
document is what is specific to the client.

## The map

```
client/src/
  main.tsx            mounts the router
  App.tsx             every route, and which ones are behind RequireAuth
  api.ts              the one place that talks to /api for posts, tags and chats
  types.ts            the response shapes, mirroring docs/ai/API_CONTRACT.md
  pages/              one file per route
  components/         small shared pieces (Header, Field, Status, Pagination, TagList)
  auth/               session, context, guards, the auth endpoints, permission helpers
  admin/              the admin page's sections and its own API calls
  styles.css          all of the CSS, one file
```

## Data flow

- **Every request goes through `api.ts`.** It adds the base path, serialises the body, parses the
  response and turns a non-2xx into an `ApiError` carrying `status` and, for a 400, the per-field
  `errors`. A component never calls `fetch` for the API itself.
- **The session lives in `auth/session.ts`, outside React.** The access token is kept in memory and
  never in `localStorage`. `authorizedFetch` adds the bearer token and refreshes once on a 401,
  sharing the one refresh in flight - two refreshes at the same time would revoke each other's
  token. Components read the session with `useAuth()`.
- **Types mirror the contract.** When `API_CONTRACT.md` changes, `types.ts` changes with it. The
  client trusts the API to match the contract and does not re-validate every field; where a body is
  genuinely untrusted (the `data` of a stream part), there is a small type guard, as in
  `isProgressStep` and `sourcesOf` in `AskPage.tsx`.

## Every screen handles four states

Loading, empty, error, and content. The shared pieces exist so this is one line each:

```tsx
if (error && !post) return <ErrorBox error={error} />;
if (!post) return <Loading>Loading post…</Loading>;
```

- `ErrorBox` renders `error.message` with `role="alert"`; `Loading` renders a `.status` line.
- The empty state tells the reader what to do next, and takes the login state into account - see
  `PostsList.tsx`: "No posts yet. Write the first one." for a logged-in user, "Log in to write
  one." otherwise.
- A 503 from an AI route means the feature is not configured. Show the server's message; do not
  retry and do not hide the button.

## Permissions are shown, never enforced

`auth/permissions.ts` decides what the UI offers: `canEditPost` hides Edit and Delete,
`isLimitedUser` hides the picture field for an unconfirmed email. The server enforces the same
rules, and the browser test in `e2e/posts.spec.ts` checks both sides. Never treat a hidden button
as a security measure, and never skip the server-side rule because the UI hides the path to it.

## The chat

`pages/AskPage.tsx`, built on `@ai-sdk/react` `useChat` with `DefaultChatTransport`:

- The major version must match the backend `ai` package: `@ai-sdk/react` 4.x with `ai` 7.x. Version
  3.x speaks an incompatible protocol - see `docs/ai/TECH_NOTES.md`.
- `/ask` is a new chat and gets its id up front; after the first answer is saved the URL becomes
  `/ask/<threadId>` without remounting, so a reload reopens the same chat.
- Transient progress arrives as `data-step` parts through `onData` and is not stored in the
  messages; sources arrive as a `data-sources` part and are rendered with their citation numbers.
- The transport's `fetch` is `checkedFetch`, which surfaces the server's `{ message }` instead of a
  bare status code. `prepareSendMessagesRequest` sends only the new message: the server keeps the
  history, and an earlier voice recording would otherwise be uploaded again with every question.
- Voice messages are recorded by `useVoiceRecorder.ts` and sent as a `file` part plus a
  `data-voice` part with the duration. What the model heard arrives as a `data-transcript` part of
  the answer; a saved chat has the transcript as the message text and no audio.

## Styling

- Hand-written CSS in one file, no UI kit, no CSS-in-JS, no Tailwind.
- Colours and spacing come from the custom properties at the top of `styles.css` (`--accent`,
  `--muted`, `--border`, …). Do not hard-code a colour that already has a variable.
- Class names are plain and descriptive: `.post-page`, `.thread-list`, `.bubble.assistant`,
  `.meta`, `.empty`. The browser tests use a few of them, so renaming one means updating `e2e/`.
- A comment in the CSS explains a rule that looks odd, not a rule that reads itself.

## The dev server

`vite.config.ts` proxies `/api` and uploaded images to the backend, so there is no CORS setup and
no base URL to configure. `API_URL` points it somewhere else; `e2e/` uses that to run a second
instance on another port.

## Before handing the work on

- `npm run build` inside `client/` - it typechecks first, so this is the gate.
- The four states exist on every screen you touched.
- Nothing outside `client/` changed.
- If a visitor-facing path changed, say whether `e2e/` needs a new spec and which one.

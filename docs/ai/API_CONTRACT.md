# API contract

Base URL: `/api`. JSON in and out unless stated. Errors: `{ "message": "..." }`.

Errors common to every route:
- Broken JSON: `400` "Invalid JSON body". JSON that is not an object (an array, a string): `400` "The request body must be a JSON object". Over 100 KB of JSON: `413` "Request body is too large".
- A database that cannot be reached (PostgreSQL or MongoDB): `503` "The service is temporarily unavailable. Try again in a moment." with `Retry-After: 5`. Any other unexpected error: `500` "Internal server error". The details are only logged, as `[error] <METHOD> <path>: <description>` without query parameters, so no email, hash or token reaches the logs.
- `401` from a protected route carries `WWW-Authenticate: Bearer` (no token) or `Bearer error="invalid_token"` (a token that is invalid or expired).
Post updates are `PUT /api/posts/:id` (JSON or multipart, see section 1).

## 0. Authentication and roles

Users live in PostgreSQL (`users`, `refresh_tokens`); posts, vectors and chats stay in MongoDB and refer to a user by id (uuid). Roles: `user` (default) and `admin`.

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| POST | `/api/auth/register` | `{ "email", "password", "name" }` | `201` `AuthResult` + refresh cookie | `400` validation, `409` email taken, `429` |
| POST | `/api/auth/login` | `{ "email", "password" }` | `200` `AuthResult` + refresh cookie | `400` validation, `401` "Invalid email or password", `429` |
| POST | `/api/auth/refresh` | - (refresh cookie) | `200` `AuthResult` + a new refresh cookie (rotation) | `401` missing, unknown, expired or already used token (cookie cleared), `429`. A used token presented again more than 30 s after its use revokes every token of that login (reuse detection); logout also ends the whole login |
| POST | `/api/auth/logout` | - (refresh cookie) | `204`, the token is revoked and the cookie cleared | - |
| GET | `/api/auth/me` | - (`Authorization: Bearer`) | `200` `User` | `401` |

- `User` = `{ "id", "email", "name", "role", "emailVerified" }`. `AuthResult` = `{ "accessToken", "user": User }`.
- **Access token**: a JWT (HS256, `JWT_SECRET`), valid 15 minutes, claims `sub` (user id), `role`, `name`, `ev` (email verified). Sent as `Authorization: Bearer <token>`. The client keeps it in memory only (not localStorage) and restores the session on page load with `POST /api/auth/refresh`.
- **Refresh token**: 32 random bytes in the `refresh_token` cookie (`HttpOnly; Secure; SameSite=Strict; Path=/api/auth`, 30 days). Only its SHA-256 hash is stored. Each refresh deletes the old token and issues a new one; logout deletes it. A client must not run two refreshes at once (one shared in-flight promise).
- **Validation** (zod, every endpoint with a body): `400 { "message": "Invalid request body", "errors": [{ "field", "message" }] }`. Register: `email` a valid address (stored lower-cased), `password` 8 to 72 characters, `name` 1 to 50 characters after trimming. Login: `email` and `password` non-empty.
- Registration always creates role `user`; a `role` in the body is ignored. The first admin is set with `npm run auth:make-admin -- <email>`.
- Login answers the same `401` for an unknown email and a wrong password.
- `register` and `login` share a per-IP rate limit (`AUTH_RATE_LIMIT_PER_MINUTE`, default 10); `refresh` has its own, six times larger, because the client refreshes on every page load. `login` is also limited per email (`LOGIN_ATTEMPTS_PER_ACCOUNT` per 15 minutes, default 10, from any IPs): over it `429` "Too many login attempts for this account. Try again in N minutes." with `Retry-After`, the same whether or not the account exists. All rate limits and the mail cap are counted in MongoDB (`rate_limits`, TTL index), so they survive restarts and deploys; if MongoDB fails, requests are let through and the error is logged.
- Missing or invalid access token on a protected route: `401 { "message": "Authentication required" }`. Logged in but not allowed: `403 { "message": "..." }`.

### 0.1 Email verification, password reset, Google sign-in

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | `/api/auth/options` | - | `200 { "google": boolean, "email": boolean }`: which features this server has configured | - |
| POST | `/api/auth/verify-email` | `{ "token" }` | `200 { "user": User }`, the email is now verified (no login needed: the link may open in another browser) | `400` validation, `400` "This link is invalid or has expired" |
| POST | `/api/auth/resend-verification` | - (`Authorization: Bearer`) | `202 { "message" }` | `401`, `409` "Your email is already verified", `429` (one mail a minute per user, plus the IP limit), `503` email not configured |
| POST | `/api/auth/forgot-password` | `{ "email" }` | `202 { "message": "If an account exists for this email, we sent a link to reset the password." }`, the same for unknown emails | `400` validation, `429`, `503` email not configured |
| POST | `/api/auth/reset-password` | `{ "token", "password" }` | `204`. All sessions of the user end; they log in with the new password. The email counts as verified | `400` validation (password rules as on register), `400` "This link is invalid or has expired" |
| POST | `/api/auth/request-account-deletion` | - (`Authorization: Bearer`) | `202 { "message" }`, a confirmation link is mailed to the account's address | `401`, `429` (one mail a minute per user, plus the IP limit), `503` email not configured |
| POST | `/api/auth/confirm-account-deletion` | `{ "token" }` | `204`. The account is deleted, every session ends and the refresh cookie is cleared (no login needed: the mail may open in another browser) | `400` validation, `400` "This link is invalid or has expired" |
| GET | `/api/auth/google?returnTo=/path` | - (a page navigation, not fetch) | `302` to Google's consent page | not configured: `302` to `/login?error=google_unavailable` |
| GET | `/api/auth/google/callback` | - (Google redirects here) | `302` to `returnTo` (a same-site path, default `/`) with the refresh cookie set; the client's usual refresh on page load then logs the user in | any failure: `302` to `/login?error=google` |

- `User` gains `"emailVerified": boolean`. Nothing is blocked for unverified users; the client shows a banner with a resend button.
- **Mail links** open SPA pages, which POST the token: `/verify-email?token=…`, `/reset-password?token=…` and `/delete-account?token=…` (built from `APP_URL`, never from the request's Host). Tokens: 32 random bytes, only a SHA-256 hash stored, single use; verify links last 24 hours, reset links 1 hour, deletion links 15 minutes. A new mail of a kind replaces the earlier link of that kind. The token is **POSTed from the page, never read from a GET**: mail providers open links on their own to check them, and for the deletion link a GET would delete the account for them.
- **Deleting an account** happens in the order set out in `docs/DATA_OWNERSHIP.md`: the saved chats and the agent's memory go, the posts stay on the blog with `author` "Deleted user" and no `authorId` (and are re-indexed, so the RAG stops citing the old name), and the PostgreSQL row goes last, in the same transaction as the link that authorised it. Every step is re-runnable, so an interrupted deletion is finished by pressing the button again.
- Mails have an HTML part and a plain-text part with the same link (`src/shared/mail/templates.ts`).
- Mail is sent through SMTP (`SMTP_USER`, `SMTP_PASS`; Gmail by default). Without it, a dev server prints the links to its console, and a production server has email off (`options.email = false`, the mail endpoints answer `503`, sign-up works without the verification mail).
- **Google** (OpenID Connect, authorization code with PKCE, `state` and `nonce`): a known Google account logs in; otherwise an existing user with the same email is linked when Google says the email is verified (if that user had not verified their email, their password is removed and their sessions end, since whoever set it never proved they own the address); otherwise a new user is created with a verified email and no password. Users without a password log in with Google, or set one through "Forgot password". A password login for them is the usual `401`.

### 0.2 Admin (role `admin` only)

Every route under `/api/admin` needs a login (`401`) and the `admin` role (`403` "You do not have permission to do this") The role is checked in the database on every request, so a demoted admin is refused at once, not when the access token expires.

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| GET | `/api/admin/stats` | - | `200 AdminStats` | - |
| GET | `/api/admin/users?page=&limit=&q=` | - | `200 { items: AdminUser[], total, page, limit, pages }`, newest first; `limit` 1 to 100 (default 20); `q` matches part of the email or name, case-insensitive | `400` bad page or limit |
| PATCH | `/api/admin/users/:id/role` | `{ "role": "user" \| "admin" }` | `200 AdminUser` | `400` validation, `404` "User not found", `409` "You cannot change your own role" |

```json
AdminStats = {
  "users": { "total": 12, "verified": 9, "admins": 1, "google": 4, "newLast7Days": 3 },
  "posts": { "total": 40, "withoutOwner": 6, "newLast7Days": 5, "topAuthors": [{ "name": "Ann", "count": 7 }] },
  "chats": { "total": 18 },
  "ai": {
    "enabled": true, "configured": true, "provider": "gemini", "model": "gemini-flash-lite-latest",
    "dailyLimit": 100, "userDailyLimit": 20, "usedToday": 14, "cooldownSeconds": 0,
    "last7Days": [{ "day": "2026-12-10", "count": 3 }, "... 7 entries, oldest first, today last, zeros included"],
    "topUsersToday": [{ "userId": "…", "name": "Ann", "count": 6 }]
  },
  "features": { "email": true, "google": false }
}
AdminUser = { "id", "email", "name", "role", "emailVerified", "hasPassword", "google", "createdAt" }
```

- `topAuthors` and `topUsersToday`: at most 5, largest first. `name` in `topUsersToday` is `null` for a deleted user. `withoutOwner`: posts from before logins (admin-only to edit). `cooldownSeconds`: seconds left of the pause after the provider answered `429` (0 = none). Days are UTC.
- A role change applies to the user's next token refresh (within 15 minutes). Taking the admin role away also ends their sessions (refresh tokens deleted). Admins cannot change their own role, so the last admin cannot lock everyone out.

Who may do what:

| Action | Anonymous | `user` | `admin` |
|---|---|---|---|
| Read posts, tags, search (`GET /api/posts*`, `GET /api/ai/search`) | yes | yes | yes |
| Create a post | `401` | yes, as its author | yes, as its author |
| Edit or delete a post | `401` | only their own (`403` otherwise) | any |
| AI routes (`ask`, `chat`, `summary`, `tags`) and saved chats (`/api/ai/threads*`) | `401` | yes, own chats only | yes, own chats only |
| Admin page: stats, users, roles (`/api/admin/*`) | `401` | `403` | yes, but not their own role |

## 1. Existing post endpoints

| Method | Path | Body | Success | Errors |
|---|---|---|---|---|
| POST | `/api/posts` | JSON, or `multipart/form-data` with optional `picture` file | `201` post | `400`, `413`/`415` picture, `500` |
| GET | `/api/posts?page=&limit=&tag=` | - | `200` `{ items: Post[], total, page, limit, pages }`, newest first. `page` from 1 (default 1), `limit` 1 to 50 (default 10); a page past the end has empty `items`. With `tag`, only posts that have it (normalized like below), and `total` counts only those | `400` invalid `page`/`limit`, repeated `tag`; `500` |
| GET | `/api/posts/tags` | - | `200` `[{ "tag", "count" }]`, the 30 most used tags | `500` |
| GET | `/api/posts/:id` | - | `200` `Post` | `400` bad id, `404`, `500` |
| PUT | `/api/posts/:id` | JSON, or `multipart/form-data` with optional `picture` | `200` updated `Post` | `400` invalid, `404`, `413`/`415` picture, `500` |
| PUT | `/api/posts` (deprecated) | the same with `_id` in the body; kept for one release for pages loaded before the change | as above | `400` no `_id` |
| DELETE | `/api/posts/:id` | - | `200` deleted `Post` | `400`, `404`, `500` |
| GET | `/api/health` | - | `200` `{ "status": "ok", "mongo": "up", "postgres": "up" }`: MongoDB connected and PostgreSQL answers `select 1` within 3 s. Public, and wakes a suspended Neon compute | `503` with `"down"` on the failing one |
| GET | `/api/health/live` | - | `200` `{ "status": "ok", "mongo": "up" }`, no database query (the Docker healthcheck) | `503` `{ "status": "unavailable", "mongo": "down" }` |

`Post` = `{ _id, author, authorId?, title, content, tags, picture?, __v }`. `author` is the owner's display name at creation, `authorId` the owner's user id (absent on posts from before logins: admin-only). `picture` is a file name served at `/<picture>`.

Behavior added by the AI feature:
- After a successful create, update or delete, the post is indexed or re-indexed or its chunks are removed, in the background after the response (one job at a time, in order), so a new post shows up in search and AI answers a moment later. Indexing errors are logged and do not change the response (see REQUIREMENTS FR-6).
- `PUT /api/posts/:id` with `multipart/form-data`: the fields are the post fields; `picture` is optional. Without a file, `picture` is unchanged.

Hardening:
- `tags`: a JSON array of strings, or a comma-separated string (multipart). Each tag is trimmed, lower-cased, loses a leading `#`, and spaces become dashes; empties and duplicates are dropped. At most 5 tags of letters, digits and dashes, up to 30 characters each, otherwise `400`. Sent: replaces the tags (`[]` or `""` clears them). Not sent: unchanged.
- Only `title`, `content` (non-empty strings, at most 200 and 100000 characters) and `tags` are taken from the body, validated with zod: an empty, missing (on create) or non-text value is `400 { message: 'Invalid request body', errors: [{ field, message }] }`. `author`, `authorId`, `picture`, `__v`, unknown fields and update operators (`$set`, `$rename`, …) are ignored; the author is the logged-in user. `PUT` is a partial update of the fields sent; an admin's edit keeps the author. The ownership check (`403`) runs before an uploaded file is stored. An account with an unconfirmed email (admins excepted) cannot add a picture (`403` "Confirm your email to add pictures to posts.", checked before anything is stored) and may create `UNVERIFIED_POSTS_PER_DAY` posts per UTC day (default 3; over it `429` with `Retry-After`); edits without a picture are allowed.
- `picture` must be PNG, JPEG, GIF, WebP or AVIF, at most 5 MB and 50 megapixels, one file. The server decodes it and encodes it again: the type comes from the decoded content (not the client's content type or file name), EXIF/GPS and other metadata are dropped after applying the orientation, sides are scaled down to at most 2000 px, and AVIF is stored as WebP. Anything else is `415` or `413` with a message, and nothing is stored. The stored name is a UUID with an extension chosen by the server.
- Replacing a picture deletes the old file; deleting a post deletes its picture. A failed write deletes the file it uploaded.
- Files under `/` are served with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`.
- A `500` always says "Internal server error"; the detail is only logged. Malformed JSON → `400` "Invalid JSON body". An unknown `/api` route → `404` JSON.

## 2. AI endpoints

Prefix: `/api/ai`. `POST /ask`, `POST /chat`, summary and tags return `503 { "message": "AI features are not configured" }` when the selected provider has no key (`ANTHROPIC_API_KEY` for `LLM_PROVIDER=anthropic`, `GEMINI_API_KEY` for `gemini`). `GET /search` and the saved-chat routes (2.6) work without a key.

Rate limit: `ask`, `chat`, summary and tags allow `AI_RATE_LIMIT_PER_MINUTE` requests per minute per client IP (default 20, `0` = off). Over it: `429` "Too many AI requests. Wait a minute and try again." with `Retry-After`. Counted in MongoDB, so a deploy does not reset it.

Spending guards on the same four routes, checked in this order before any model call (search and saved chats are never guarded):
0. Login: `401` "Authentication required" without a valid access token.
1. `AI_ENABLED=false`: `503` "AI features are paused on this demo. Posts and search still work."
2. No key: `503` as above.
3. Provider cooldown: after the provider answered `429`, the routes answer `429` themselves for `AI_QUOTA_COOLDOWN_SECONDS` (default 300), with `Retry-After`, without calling the provider.
4. Per-IP rate limit (above).
5. Per-user daily limit: at most `AI_USER_DAILY_LIMIT` requests per UTC day for one user (default 30, `0` = off), counted in `ai_usage` under `<day>:user:<userId>`. Over it: `429` "You have used today's AI requests for your account. Try again tomorrow; posts and search still work." with `Retry-After`.
   An account with an unconfirmed email (the access token's `ev` claim is false; admins excepted) gets `AI_UNVERIFIED_DAILY_LIMIT` (default 3) instead, and all such accounts together at most `AI_UNVERIFIED_POOL_DAILY_LIMIT` (default 30, key `<day>:unverified`). Over them: `429` with `Retry-After` and a message saying that confirming the email lifts the limit.
6. Daily limit: at most `AI_DAILY_LIMIT` requests per UTC day for the whole app (default 200, `0` = off), counted atomically in MongoDB (`ai_usage`, one document per day). Over it: `429` "Today's AI request limit for this demo is used up. Try again tomorrow; posts and search still work." with `Retry-After` until the next UTC midnight. A request refused by an earlier guard is not counted.

A client that disconnects (closed tab, Stop button) aborts the run: no further model calls, and the turn is not saved.

Provider errors, for every endpoint that calls a model: `429` with "The AI provider rate limit or free quota was reached. Try again in a few minutes; posts and search still work." (it also starts the cooldown), `503` with "The AI model is busy right now. Try again in a moment.", `502` "AI model request failed" otherwise. The raw upstream text is only logged.

### 2.1 `POST /api/ai/ask`

Non-streaming answer, runs the agent graph once.

Request
```json
{ "question": "What did the blog say about vector indexes?", "threadId": "optional-uuid" }
```
- `question`: string, required, trimmed, 1 to 1000 characters.
- `threadId`: string, optional, 1 to 100 letters, digits, `-` or `_`. When present, memory is kept for that thread and the turn is saved to `chat_threads` (2.6).

Response `200`
```json
{
  "answer": "Atlas vector indexes need numDimensions to match the embedding size [1].",
  "sources": [
    { "postId": "65f0c1…", "title": "Vector search basics", "author": "Ada" }
  ]
}
```
- `sources` is in citation order: `[1]` is `sources[0]`. Empty when the answer is "not found".

Errors: `400` missing or empty `question` or invalid `threadId`; `429`/`502`/`503` provider errors (see above); `503` no API key.

### 2.2 `POST /api/ai/chat`

Streaming chat in the Vercel AI SDK UI message stream format (SSE), for `useChat` with the default transport.

Request
```json
{
  "threadId": "7b1f…-uuid",
  "messages": [
    { "id": "m1", "role": "user", "parts": [{ "type": "text", "text": "Who wrote about LangGraph?" }] }
  ]
}
```
- `threadId`: string, required, 1 to 100 letters, digits, `-` or `_` (the client uses `crypto.randomUUID()`). `400` if missing or invalid. Each finished turn is saved to `chat_threads` before the `finish` chunk.
- `messages`: `UIMessage[]` as sent by `useChat`. The server uses only the last `user` message (the client sends just that one). Earlier turns come from the thread memory, not from this array.

A voice message replaces the text with the recording, as a `file` part with a base64 data URL, and its duration in a `data-voice` part:
```json
{ "id": "m2", "role": "user", "parts": [
  { "type": "file", "mediaType": "audio/webm", "url": "data:audio/webm;codecs=opus;base64,GkXfo…" },
  { "type": "data-voice", "data": { "seconds": 7 } }
] }
```
- Formats: WebM, Ogg or MP4 audio (what `MediaRecorder` records in Chrome, Firefox and Safari), checked by their first bytes. At most 600 000 bytes decoded (`413`); the request body of this route may be up to 1 MB. `seconds` is clamped to 1 to 60 and only shown, never trusted for anything else.
- Gemini only: with `LLM_PROVIDER=anthropic` a voice message is refused with `400`.
- The recording goes to the model once (`transcribeVoice` in `agent/actions.ts`), which returns the transcript and a search query; the graph then runs on the transcript, and its rewrite step makes no model call. The audio is not stored anywhere: the saved turn keeps the transcript as its question and the duration as `voiceSeconds`.

Response `200`
- Headers: `Content-Type: text/event-stream`, `x-vercel-ai-ui-message-stream: v1`, `Cache-Control: no-cache`.
- Body: UI message stream chunks, ending with `data: [DONE]`.

Chunk types the server emits (all part types are AI SDK UI message chunks):

| Chunk | Meaning |
|---|---|
| `start` | new assistant message |
| `start-step` / `finish-step` | one model or graph step |
| `text-start`, `text-delta`, `text-end` | answer text |
| `tool-input-start`, `tool-input-available` | a tool call with its input (`toolName`, `toolCallId`, `input`) |
| `tool-output-available` | tool result (`toolCallId`, `output`) |
| `data-step` (transient) | graph node status: `{ node: "listen" \| "rewrite" \| "retrieve" \| "grade" \| "answer" \| "not_found", status: "running" \| "done" }`; `listen` only for a voice message |
| `data-transcript` | a voice message only, before `start`: `{ text }`, what the model heard |
| `data-sources` | `{ sources: [{ postId, title, author }] }` after the answer is complete |
| `error` | error text, stream ends |
| `finish` | message finished |

Tool names used by the agent: `search_posts`, `get_post`, `posts_by_author`, `list_posts`. Tool output names each post's author with its user id when it has one; `posts_by_author` takes `authorId` (exactly one user) or a name (every author using it). In the UI message, tool parts are typed `tool-<name>`.

Errors before the stream starts: `400` (bad body, a voice message that is not valid audio, or a voice message with Claude), `413` (a voice message over the size limit), `503` (no key). Errors after the stream starts are sent as `error` chunks with a safe text: the rate-limit or busy message above, or "The answer could not be generated.". A voice message that cannot be transcribed ends with "The voice message could not be understood. Try again, or type the question.", and one with no speech with "No speech was heard in the voice message. Try again closer to the microphone."; neither is saved.

### 2.3 `POST /api/ai/posts/:id/summary`

One-shot summary of a stored post.

Request: no body.

Response `200`
```json
{ "summary": "A short walkthrough of chunking and embedding posts for Atlas Vector Search." }
```
- 2 to 4 sentences, plain text.

Errors: `400` invalid id; `404` post not found; `502` model error; `503` no key.

### 2.4 `POST /api/ai/posts/:id/tags`

Structured suggested tags. Not saved automatically.

Request: no body.

Response `200`
```json
{ "tags": ["rag", "vector-search", "mongodb"] }
```
- 3 to 6 items, lowercase, no spaces (hyphens allowed), unique.

Errors: `400` invalid id; `404`; `502`; `503`.

### 2.5 `GET /api/ai/search`

Semantic search over chunks, no LLM. Used by the UI and the eval harness. Public, but limited to `AI_SEARCH_RATE_LIMIT_PER_MINUTE` requests per minute per client IP (default 30; over it `429` "Too many searches. Wait a minute and try again." with `Retry-After`), since each request embeds the query on the CPU.

Query parameters
- `q`: string, required, 1 to 500 characters.
- `limit`: integer, optional, 1 to 10, default `RAG_TOP_K` (4).
- `authorId`: string, optional, pre-filter by the author's user id (letters, digits, `_`, `-`; otherwise `400`). Not by display name: names are neither unique nor protected, so a name filter could be matched by anyone using it.

Response `200`
```json
{
  "query": "vector index dimensions",
  "hits": [
    { "postId": "65f0c1…", "title": "Vector search basics", "author": "Ada", "authorId": "1a92…", "score": 0.82, "snippet": "…numDimensions must equal the embedding size…" }
  ]
}
```
- `hits`: one per post, sorted by `score` descending, `snippet` is at most 300 characters.

Errors: `400` missing or invalid `q` or `limit`; `500`. This endpoint works without `ANTHROPIC_API_KEY`.

### 2.6 Saved chats: `GET /api/ai/threads`, `GET /api/ai/threads/:id`, `DELETE /api/ai/threads/:id`

Every finished turn of `/chat` (and of `/ask` when a `threadId` is given) is saved as a transcript in `chat_threads`. These routes need a login but no API key. A user sees, continues and deletes only their own chats: the same `threadId` from another user is a separate chat, and another user's id is `404`. `:id` and `threadId` are 1 to 100 letters, digits, `-` or `_` (the client uses `crypto.randomUUID()`).

`GET /api/ai/threads` → `200`, at most 50, newest first:
```json
[{ "threadId": "9d3b…", "title": "Which posts did Max write?", "updatedAt": "2026-12-15T14:03:00.000Z", "turnCount": 3 }]
```
The title is the first question (up to 80 characters).

`GET /api/ai/threads/:id` → `200` with the chat as AI SDK UI messages, ready for `useChat({ messages })`:
```json
{
  "threadId": "9d3b…",
  "title": "Which posts did Max write?",
  "updatedAt": "…",
  "messages": [
    { "id": "9d3b…-u0", "role": "user", "parts": [{ "type": "text", "text": "Which posts did Max write?" }] },
    { "id": "9d3b…-a0", "role": "assistant", "parts": [
      { "type": "text", "text": "Max wrote … [1][2]." },
      { "type": "data-sources", "data": { "sources": [{ "postId": "…", "title": "…", "author": "Max" }] } }
    ] }
  ]
}
```
Tool calls and steps are not stored; the answer text and its sources are. A voice turn's user message is `[{ "type": "data-voice", "data": { "seconds": 7 } }, { "type": "text", "text": "<transcript>" }]`; the recording itself is not kept.

`DELETE /api/ai/threads/:id` → `204`. Deletes the transcript and the agent's memory for the thread (`checkpointer.deleteThread`).

Errors: `400` invalid id; `404` unknown thread; `500`.

## 3. Environment variables

| Name | Required | Default | Used by |
|---|---|---|---|
| `DB_URL` | yes (existing) | - | MongoDB connection |
| `PORT` | no (existing) | `5050` | server |
| `LLM_PROVIDER` | no | `anthropic` | `anthropic` or `gemini`, selects the model for every LLM call |
| `ANTHROPIC_API_KEY` | with `anthropic` | - | `@langchain/anthropic`, `@ai-sdk/anthropic` |
| `ANTHROPIC_MODEL` | no | `claude-opus-5-5` | Claude model |
| `GEMINI_API_KEY` | with `gemini` | - | `@langchain/google-genai`, `@ai-sdk/google` |
| `GEMINI_MODEL` | no | `gemini-flash-lite-latest` | Gemini model |
| `AI_EMBEDDING_MODEL` | no | `Xenova/all-MiniLM-L6-v2` | local embedder (must produce 384 dims) |
| `AI_VECTOR_INDEX` | no | `post_chunks_vector_index` | vector search index name |
| `AI_CHUNK_SIZE` | no | `800` | splitter |
| `AI_CHUNK_OVERLAP` | no | `100` | splitter |
| `RAG_TOP_K` | no | `4` | retrieval |
| `AI_MAX_STEPS` | no | `4` | max tool rounds in the agent |
| `AI_MAX_TOKENS` | no | `16000` | max output tokens per model call (Claude's thinking counts toward it) |
| `AI_HISTORY_TURNS` | no | `10` | earlier user turns of a thread sent to the answer model (the checkpointer keeps all) |
| `AI_RATE_LIMIT_PER_MINUTE` | no | `20` | model-calling requests per minute per client IP; `0` turns the limit off |

`.env.example` gets all of these, with both keys empty.

## 4. Data model

### 4.1 `posts` (existing)

`{ author: String (required), authorId: String, title: String (required), content: String (required), picture: String, tags: [String], createdAt: Date, updatedAt: Date }`. `createdAt`/`updatedAt` are set by Mongoose; posts from before them get both from their ObjectId with `npm run posts:backfill-dates` (once, idempotent).

### 4.2 `post_chunks` (new)

One document per chunk.

```json
{
  "_id": "ObjectId",
  "postId": "65f0c1… (string of the post _id)",
  "title": "Vector search basics",
  "author": "Ada",
  "authorId": "1a92… (the owner's user id; null for legacy posts)",
  "chunkIndex": 0,
  "text": "chunk text …",
  "embedding": [0.012, -0.034, "… 384 numbers in total"]
}
```
- `postId` is stored as a string (for the vector filter). `authorId` is the filter field for the author; chunks indexed before it existed get it from `npm run ai:reindex`.
- `embedding` is a `number[384]`, normalized.

Indexes
- Atlas Vector Search index `post_chunks_vector_index` on collection `post_chunks`:
```json
{
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 384, "similarity": "cosine" },
    { "type": "filter", "path": "postId" },
    { "type": "filter", "path": "authorId" }
  ]
}
```
- Regular index on `post_chunks.postId` (for delete-by-post and reindex). Created by `ai:create-index` as well.

### 4.3 Checkpoints (LangGraph memory)

`MongoDBSaver` writes its default collections (`checkpoints`, `checkpoint_writes`) in the same database. Documents are keyed by `thread_id`, which the API sets to `<userId>:<threadId>`. Nothing to create manually.

### 4.4 `chat_threads` (saved chats for the UI)

`{ _id: "<userId>:<threadId>", userId, threadId, title, turns: [{ question, answer, sources: [{ postId, title, author }], at, voiceSeconds? }], createdAt, updatedAt }`, at most 100 turns per thread (oldest dropped), index on `{ userId, updatedAt }`. Chats saved before logins have no `userId` and are not listed. Written after each finished turn; a write failure is logged and never fails the answer. Kept apart from the checkpoints on purpose: the checkpoints are the agent's memory (raw model messages, thinking blocks, tool calls), this is a stable read model for the UI.

## 5. npm scripts

| Script | Effect |
|---|---|
| `npm run dev` | existing, starts the server |
| `npm run ai:create-index` | creates the Atlas vector index and the `postId` index, polls until queryable |
| `npm run ai:reindex` | deletes all `post_chunks` and re-indexes every post |
| `npm run ai:eval` | offline RAG eval (hit rate at k, MRR); answer quality only with `ANTHROPIC_API_KEY` |
| `npm run ai:eval -- --live` | same retrieval metrics against Atlas, manual only |
| `npm test` | `node --test` (offline) |
| `npm run client` | Vite dev server for `client/` (proxies `/api` and images to `PORT`) |

## 6. Client routes (React, `client/`)

| Path | Page |
|---|---|
| `/` | posts list, create button |
| `/posts/new` | create form with picture upload |
| `/posts/:id` | post page, Summarize and Suggest tags |
| `/posts/:id/edit` | edit form with picture upload (multipart `PUT /api/posts/:id`) |
| `/ask` | "Ask the blog": a new chat (`useChat` to `/api/ai/chat`), sidebar with saved chats |
| `/ask/:threadId` | a saved chat, loaded from `GET /api/ai/threads/:id`; a new chat switches to this URL after its first answer |
| `/account` | what the site stores about the logged-in user, and the request for a deletion link |
| `/delete-account?token=…` | the confirmation page the deletion mail links to; nothing is deleted until the button is pressed |

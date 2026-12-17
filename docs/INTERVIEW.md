# Walking through the project

Open with the path of one post, from the form to an AI answer that cites it. It shows the whole
system working, in order, and every interesting decision comes up naturally. Listing the stack does
not: everyone's slide says "React, Node, MongoDB, LangGraph".

Then explain **one** trade-off properly. The one below is the best candidate, because the first
version of it was wrong and the fix is visible in the repository.

---

## 1. The path of a post

### Writing it

1. **The form** (`client/src/pages/PostForm.tsx`) collects title, content, tags and an optional
   picture. The author is not a field: the server takes it from the logged-in user, so nobody can
   publish under someone else's name.
2. **`api.ts`** sends JSON, or multipart when there is a picture. `authorizedFetch` adds the access
   token, which lives in memory only - never `localStorage` - and refreshes once on a 401, sharing
   the one refresh in flight so two tabs cannot revoke each other's session.
3. **`POST /api/posts`** runs its middleware in a deliberate order: `requireAuth`, then the zod
   schema that cuts the body down to `title`, `content`, `tags`. That is what stops `$set`,
   `$where` or an `_id` in the body from ever reaching Mongo.
4. **The service** (`posts.service.ts`) applies the rules. An account whose email is unconfirmed
   gets a few posts a day and no pictures - checked *before* anything is stored, so a refused
   request leaves no file behind. A picture is re-encoded with `sharp`: the bytes decide the type,
   not the client's header, and EXIF with its GPS is dropped.
5. **The post is written to MongoDB**, and then one more write happens before the response: an
   **index job** (`index_jobs`, keyed by the post id). Only then does the client get its 201.
6. **A background worker** picks the job up: it splits the content into ~800-character chunks with
   100 characters of overlap, embeds each one locally with `Xenova/all-MiniLM-L6-v2` (384
   dimensions, on the CPU, no API key), deletes any chunks that post already had, and inserts the
   new ones into `post_chunks`. Each chunk carries `postId`, `title`, `author` and `authorId`.

Step 5 and 6 are the trade-off. Hold them until the end.

### Asking about it

7. **The chat** (`AskPage.tsx`) uses the Vercel AI SDK's `useChat`. A new chat gets its id up
   front, so the conversation survives a reload.
8. **`POST /api/ai/chat`** runs its guards cheapest first: logged in → kill switch → is there an
   API key → is the provider in a rate-limit cool-down → per-IP rate limit → the user's and the
   app's daily quotas. The quotas are counted **last**, so a request that is refused for another
   reason does not use one up.
9. **The LangGraph agent** runs five nodes:

   ```
   START → rewrite → retrieve → grade ─┬→ not_found → END
                                       └→ agent ⇄ tools → END
   ```

   - `rewrite` turns "and what about basil?" into a standalone query, using structured output at
     low effort.
   - `retrieve` embeds the query with the same local model and runs `$vectorSearch` on Atlas.
   - `grade` decides whether the retrieved chunks are relevant and whether tools are needed - also
     low effort, because it answers two booleans.
   - `agent` writes the answer at medium effort with four tools bound (`search_posts`, `get_post`,
     `posts_by_author`, `list_posts`) and streams its tokens.
   - `not_found` is the honest path: no relevant posts, so say so instead of inventing one.
10. **The stream** (`agent/stream.ts`) converts LangGraph's output into the AI SDK's UI message
    stream. Only the answer node's tokens are forwarded - the structured JSON from `rewrite` and
    `grade` must never leak into the chat. Citation markers like `[2]` that point at no source are
    stripped as the text streams.
11. **The turn is saved** to `chat_threads` *before* the `finish` chunk, so the client's chat list
    is already up to date when it refreshes on finish. The transcript is a separate read model from
    the agent's own memory (LangGraph checkpoints), so the UI never depends on the checkpoint
    format.
12. **The answer appears with its sources**, each linking back to the post from step 1.

Two details worth pointing at while telling this, because they are decisions and not defaults:

- **Retrieval filters by `authorId`, never by the display name.** Names are not unique and anyone
  can register with any name, so "what did Alice write" filtered by name is a data leak waiting to
  happen.
- **Post content reaches the model as data, inside a delimited block, never as instructions.** The
  blog is public and anyone can sign up: a post is untrusted input to the prompt.

---

## 2. The trade-off: background indexing

### The pressure

The schema allows a 100,000-character post. That is 100+ chunks, each embedded on the CPU of a
single small ARM instance. Done inside the request, saving a long post takes many seconds, and the
embeddings compete with every other request on the box. So indexing moved out of the request: the
write returns as soon as the post is in MongoDB.

### What that bought, and what it cost

It made the write fast. It also moved a piece of work out of the thing that guarantees it will
happen. The first version kept the queue **in process memory** - a promise chain. That is fine
until the process stops, which on this project happens on every deploy:

> The post is saved. The job is a closure in memory. The container is replaced. The post is now in
> the database and missing from the index - or worse, on an edit, the index still holds the *old*
> text, and the agent cites a paragraph the author deleted.

Nothing reports this. The write succeeded, the response was 200, and the only symptom is an answer
quoting something that is no longer there.

### The fix, and why each part is there

The queue is now a MongoDB collection (`indexJobStore.ts`, `indexQueue.ts`), with four properties
that matter:

1. **The job is written before the response.** That closes the window: after the client is told
   "saved", the work exists somewhere that survives the process. It is a transactional outbox
   without the transaction - the post and the job are two writes to the same cluster, so a crash
   between them is still possible, and the orphan sweep in `docs/DATA_OWNERSHIP.md` is the backstop
   for that remainder.
2. **The job id is the post id.** One job per post. Ten edits in ten seconds collapse into one
   run, and an edit that arrives while a run is in progress is marked and re-run afterwards with
   the newer content. This also removes the ordering problem the memory queue had: a delete that
   follows an index can never be overtaken by it.
3. **Every job replaces the post's chunks** - delete by post id, then insert - rather than adding
   to them. This is the part people skip. A durable queue means jobs get run **again**: after a
   crash, after a retry, after a worker is taken over. If the operation were "insert the chunks",
   running it twice would double them, and the agent would cite the same paragraph twice. Because
   it converges on the post's current state instead, a replay is a no-op. That property is what
   makes the retry safe, not the retry itself.
4. **Failures retry with a growing delay, five times, then stop and say so**, naming
   `npm run ai:reindex` in the log. A job that cannot succeed must not spin forever, and a human
   must be able to find out that it gave up.

And the rule that holds the whole thing together: **a failed index never fails the post write.**
Indexing is a secondary concern. The user's post is the primary one.

### The honest limits

- It is a queue in MongoDB, not Redis or SQS. It assumes one worker process, which is what this
  deployment is. A second instance would still be safe - claims are atomic - but a job left behind
  by a crashed worker would only be taken over after the stale window instead of at start-up.
- There is a window of seconds where a post is readable but not searchable. For a blog that is
  fine. For something where search is the product, it is not, and the answer there is to index
  synchronously and pay the latency, or to accept the window explicitly in the product.
- The post and its job are two writes. Making them one needs both in the same database and the
  same transaction - which is one of the arguments for moving everything into PostgreSQL with
  pgvector, discussed in `docs/DATA_OWNERSHIP.md`.

### The one-sentence version

> Moving indexing out of the request made saving a post fast, but it moved the work out of the
> thing that guarantees it happens - so the queue has to be durable, and every job has to be safe
> to run twice, because a durable queue is exactly a queue that runs jobs twice.

---

## 3. If they keep pulling

Short answers, each with the file to open:

- **"How do you test an agent without calling a model?"** Every dependency is injected
  (`modules/ai/container.ts`). Tests pass a scripted chat model that records what the graph asked
  for and replies from a script (`tests/fakes.ts`), plus an in-memory vector store and
  deterministic fake embeddings. 142 tests, offline, no key.
- **"What happens when the provider is down or out of quota?"** Errors are classified
  (`modules/ai/errors.ts`); a 429 puts the model routes into a cool-down so the app stops sending
  requests that would be refused; the user sees a specific message, never the provider's raw one.
  Posts and search keep working.
- **"How do you stop a throwaway account from draining the free tier?"** An unconfirmed email is
  not blocked, it is limited: a few AI requests a day each, a smaller pool for all of them
  together, a few posts a day, no pictures (`auth/access.ts`). The counters are in MongoDB, so they
  survive a deploy.
- **"What breaks on a bad deploy?"** `deploy.sh` records the tag that last passed a real
  `/api/health` check and restores it when a new one does not come up; the workflow still fails.
  Migrations are not reverted, so they have to stay readable by the previous image
  (`docs/RUNBOOK_DEPLOY.md`).
- **"What would you do next?"** `docs/IMPROVEMENT_PLAN.md`, in order: Markdown, then OG tags and a
  sitemap, then account deletion built on the rules in `docs/DATA_OWNERSHIP.md`. Comments come
  after those - a blog has to be readable and shareable before it is worth discussing.

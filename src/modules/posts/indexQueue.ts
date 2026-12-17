import { setTimeout as sleep } from 'node:timers/promises';
import { getAiDeps } from '../ai/container.ts';
import { MemoryIndexJobStore, toJobPost } from './indexJobStore.ts';
import type { ClaimedIndexJob, IndexJobStore, NewIndexJob } from './indexJobStore.ts';
import type { PostLike } from '../ai/types.ts';

// RAG index updates after a post is written, run in the background and one at a time:
//   - the response does not wait for the embeddings (a 100 000-character post is 100+ chunks,
//     each embedded on the CPU);
//   - the job is written to the queue before the response, so a crash between the post write and
//     the indexing leaves a job to pick up instead of a stale index;
//   - one job at a time keeps the CPU for requests;
//   - the job id is the post id, so repeated edits of a post collapse into one run, and an edit
//     that arrives while a run is in progress is run again afterwards with the newer content.
// Every job replaces the post's chunks (delete by post id, then insert), so a job that is run
// again after a crash or a retry cannot duplicate or lose chunks: re-running is always safe.
// A failure is logged, retried with a growing delay, and never reaches the client (FR-6). A job
// that uses up its attempts is kept out of the queue for an operator to see; the escape hatch for
// an index that fell behind is npm run ai:reindex.
//
// The queue assumes one worker process (the deployment is a single container). A second process
// would still be safe - claims are atomic - but a job left running by a crashed process is only
// taken over after STALE_RUNNING_MS, instead of at start-up.

const MAX_ATTEMPTS = 5;
// Delay before a failed job is tried again, doubled per attempt up to MAX_RETRY_MS.
const DEFAULT_RETRY_MS = 2_000;
const MAX_RETRY_MS = 60_000;
// A job still marked running after this long belongs to a worker that died.
const STALE_RUNNING_MS = 10 * 60_000;
// Safety net for jobs another process left behind; start-up handles this one's own leftovers.
const POLL_MS = 60_000;
// How long one pump keeps waiting for delayed retries before it leaves them to the poll.
const MAX_IDLE_WAIT_MS = 60_000;

const memoryStore = new MemoryIndexJobStore();
let store: IndexJobStore = memoryStore;
// The pump that is running, so every caller joins the same pass instead of starting a second one.
let pump: Promise<void> | undefined;
let pollTimer: NodeJS.Timeout | undefined;
// When the worker's own last retry is due, so an idle pass sleeps exactly that long.
let nextRetryAt = 0;

const messageOf = (err: unknown) => (err as Error)?.message ?? String(err);

// Tests set AI_INDEX_RETRY_MS to a small value so a retry does not slow the suite down.
function retryBaseMs(): number {
  const raw = Number.parseInt(process.env.AI_INDEX_RETRY_MS ?? '', 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_RETRY_MS;
}

// index.ts installs the MongoDB store once connected; without it the queue stays in memory.
export function setIndexJobStore(next?: IndexJobStore): void {
  store = next ?? memoryStore;
}

// Tests start every case with an empty queue.
export function resetIndexJobs(): void {
  memoryStore.clear();
  nextRetryAt = 0;
}

// Runs one job. Both actions write the post's whole chunk set, never a part of it.
async function applyJob(job: ClaimedIndexJob): Promise<void> {
  const { indexer } = getAiDeps();
  // A job without a snapshot can only be a removal; treat a missing one the same way rather than
  // leaving the post's old chunks searchable.
  if (job.action === 'remove' || !job.post) {
    await indexer.removePost(job.postId);
    return;
  }
  // reindexPost deletes the post's chunks before inserting the new ones, which is what makes a
  // second run of the same job a no-op instead of a duplicate.
  await indexer.reindexPost(job.post);
}

async function handleFailure(job: ClaimedIndexJob, err: unknown): Promise<void> {
  const reason = messageOf(err);
  if (job.attempts >= MAX_ATTEMPTS) {
    console.error(
      `[ai-index] ${job.action} for post ${job.postId} failed ${job.attempts} times, giving up: ${reason}. ` +
        'Run npm run ai:reindex to rebuild the index.',
    );
    await store.giveUp(job.postId, reason);
    return;
  }
  const delay = Math.min(retryBaseMs() * 2 ** (job.attempts - 1), MAX_RETRY_MS);
  console.error(`[ai-index] ${job.action} for post ${job.postId} failed (attempt ${job.attempts}), retrying in ${delay} ms: ${reason}`);
  nextRetryAt = Date.now() + delay;
  await store.retryLater(job.postId, new Date(nextRetryAt), reason);
}

async function runJob(job: ClaimedIndexJob): Promise<void> {
  try {
    await applyJob(job);
  } catch (err) {
    await handleFailure(job, err);
    return;
  }
  // finish() returns false when a change arrived while the job ran: the store queued it again.
  await store.finish(job.postId);
}

// Takes jobs until none is due. Never rejects: a broken queue is logged and left to the next pass.
async function runQueue(): Promise<void> {
  const until = Date.now() + MAX_IDLE_WAIT_MS;
  for (;;) {
    let job: ClaimedIndexJob | null;
    try {
      const now = new Date();
      job = await store.claim(now, new Date(now.getTime() - STALE_RUNNING_MS));
    } catch (err) {
      console.error(`[ai-index] the job queue is unreachable: ${messageOf(err)}`);
      return;
    }
    if (job) {
      try {
        await runJob(job);
      } catch (err) {
        // Only the queue's own writes can land here; the indexing itself is handled above.
        console.error(`[ai-index] could not record the result of ${job.action} for post ${job.postId}: ${messageOf(err)}`);
      }
      continue;
    }
    // Nothing is due. A job waiting for its retry is still in the queue, so wait for it here:
    // that is what makes drainIndexing() cover retries.
    let waiting = 0;
    try {
      waiting = await store.size();
    } catch (err) {
      console.error(`[ai-index] the job queue is unreachable: ${messageOf(err)}`);
      return;
    }
    if (waiting === 0 || Date.now() >= until) return;
    await sleep(Math.min(Math.max(nextRetryAt - Date.now(), 10), 1_000));
  }
}

function kick(): Promise<void> {
  pump ??= runQueue().finally(() => {
    pump = undefined;
  });
  return pump;
}

// Writes the job, then starts the worker. Never throws: the post is already stored, and a queue
// that is unreachable must not turn a successful write into an error (FR-6).
async function enqueue(job: NewIndexJob): Promise<void> {
  try {
    await store.enqueue(job);
  } catch (err) {
    console.error(`[ai-index] could not queue ${job.action} for post ${job.postId}: ${messageOf(err)}`);
    return;
  }
  void kick();
}

// Queues the post's chunks to be written. Awaited by the service, so the job is durable before the
// client is told the post was saved.
export function enqueuePostIndexing(post: PostLike): Promise<void> {
  const snapshot = toJobPost(post);
  return enqueue({ postId: snapshot._id, action: 'upsert', post: snapshot });
}

// Queues the post's chunks to be deleted.
export function enqueuePostRemoval(postId: unknown): Promise<void> {
  return enqueue({ postId: String(postId), action: 'remove' });
}

// Resolves once the queue holds nothing that can still run (retries included). It never rejects.
// For shutdown and tests.
export function drainIndexing(): Promise<void> {
  return kick();
}

// Jobs waiting or running. 0 when the queue cannot be read, so shutdown does not block on it.
export async function pendingIndexing(): Promise<number> {
  try {
    return await store.size();
  } catch {
    return 0;
  }
}

// Called once at start-up, after MongoDB is connected: picks up jobs an earlier run left behind
// and keeps a slow poll going for anything the kick on enqueue could miss.
export async function startIndexWorker(): Promise<void> {
  try {
    const released = await store.releaseRunning();
    if (released > 0) console.log(`[ai-index] ${released} unfinished job(s) from an earlier run put back in the queue`);
  } catch (err) {
    console.error(`[ai-index] could not recover unfinished jobs: ${messageOf(err)}`);
  }
  pollTimer ??= setInterval(() => void kick(), POLL_MS);
  pollTimer.unref();
  void kick();
}

export function stopIndexWorker(): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = undefined;
}

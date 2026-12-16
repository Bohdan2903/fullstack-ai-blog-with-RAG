import { getAiDeps } from '../ai/container.ts';

type Indexer = ReturnType<typeof getAiDeps>['indexer'];

// RAG index updates after a post is written, run in the background and one at a time:
//   - the response does not wait for the embeddings (a 100 000-character post is 100+ chunks,
//     each embedded on the CPU);
//   - one job at a time keeps the CPU for requests, and keeps the order: a remove queued after an
//     index cannot be overtaken by it, so a deleted post's chunks never come back.
// A failure is logged and never reaches the client (FR-6). The queue is in memory: a job that has
// not run when the process stops is lost (npm run ai:reindex rebuilds the index).
let tail: Promise<void> = Promise.resolve();
let pending = 0;

export function enqueueIndexing(action: string, task: (indexer: Indexer) => Promise<unknown>): void {
  // The indexer of the app that queued the job (tests swap apps between cases).
  const indexer = getAiDeps().indexer;
  pending += 1;
  tail = tail.then(async () => {
    try {
      await task(indexer);
    } catch (err) {
      console.error(`[ai-index] ${action} failed:`, (err as Error).message);
    } finally {
      pending -= 1;
    }
  });
}

// Resolves once every job queued so far has run (it never rejects). For shutdown and tests.
export function drainIndexing(): Promise<void> {
  return tail;
}

export const pendingIndexing = (): number => pending;

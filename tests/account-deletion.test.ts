// Deleting an account: the mailed link, the confirmation that does the work, and what it leaves
// behind in each database. PostgreSQL is an in-memory PGlite with the real migrations; the posts
// and the chats are in-memory fakes, so no MongoDB is needed and no mail is sent.
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { eq } from 'drizzle-orm';
import type { TestContext } from 'node:test';
import Post from '../src/modules/posts/post.model.ts';
import { emailTokens, refreshTokens, users } from '../src/modules/auth/db/schema.ts';
import { DELETED_AUTHOR } from '../src/modules/posts/posts.service.ts';
import { drainIndexing } from '../src/modules/posts/indexQueue.ts';
import { createIndexer } from '../src/modules/ai/rag/indexer.ts';
import { MemoryVectorStore } from '../src/modules/ai/rag/vectorStore.ts';
import { MemoryThreadsRepo } from '../src/modules/ai/repos/threadsRepo.ts';
import type { MailMessage } from '../src/shared/mail/mailer.ts';
import {
  FakeEmbeddings,
  baseEnv,
  fakeMongoDoc,
  mockModel,
  postJson,
  readJson,
  startApp,
  startDb,
  type TestApp,
} from './fakes.ts';

interface AuthBody {
  accessToken: string;
  user: { id: string; email: string };
}

let db: Awaited<ReturnType<typeof startDb>>;
let app: TestApp;
let threads: MemoryThreadsRepo;
let vectorStore: MemoryVectorStore;
let restoreEnv: () => void;

const ANN = { email: 'ann@example.com', password: 'correct horse', name: 'Ann' };
const post = (path: string, body?: unknown, token?: string) => postJson(app.url, `/api/auth${path}`, 'POST', body, token);

before(async () => {
  db = await startDb();
});
after(async () => {
  await db.close();
});

beforeEach(async () => {
  restoreEnv = baseEnv({ APP_URL: 'https://blog.test' });
  await db.reset();
  threads = new MemoryThreadsRepo();
  vectorStore = new MemoryVectorStore();
  const indexer = createIndexer({ vectorStore, embeddings: new FakeEmbeddings(), chunkSize: 800, chunkOverlap: 100 });
  app = await startApp({ threads, indexer });
});

afterEach(async () => {
  await app.close();
  restoreEnv();
});

async function registerAnn(): Promise<AuthBody> {
  const verificationMail = app.mailer.next();
  const res = await post('/register', ANN);
  assert.equal(res.status, 201);
  await verificationMail; // sent in the background; wait so it cannot land in the next assertion
  return readJson<AuthBody>(res);
}

// Asks for the deletion link and returns its token, checking it points at the app's own page.
async function deletionToken(accessToken: string): Promise<{ token: string; mail: MailMessage }> {
  const pending = app.mailer.next();
  const res = await post('/request-account-deletion', undefined, accessToken);
  assert.equal(res.status, 202);
  const mail = await pending;
  const match = mail.text.match(/https:\/\/blog\.test\/delete-account\?token=([A-Za-z0-9_-]+)/);
  assert.ok(match?.[1], `a delete-account link in:\n${mail.text}`);
  return { token: match[1], mail };
}

// Two posts by Ann and one by someone else, with the Post statics the service calls stubbed.
function mockPosts(t: TestContext, authorId: string) {
  const stored = [
    { _id: new mongoose.Types.ObjectId(), author: 'Ann', authorId, title: 'Mine', content: 'Tomatoes and basil.' },
    { _id: new mongoose.Types.ObjectId(), author: 'Ann', authorId, title: 'Also mine', content: 'Beans climb the fence.' },
    { _id: new mongoose.Types.ObjectId(), author: 'Bob', authorId: 'someone-else', title: 'Not mine', content: 'Other text.' },
  ];
  mockModel(t, Post, 'find', (filter: Record<string, unknown>) => {
    const match = (p: (typeof stored)[number]) =>
      'authorId' in filter ? p.authorId === filter.authorId : (filter._id as { $in: unknown[] }).$in.includes(p._id);
    const found = stored.filter(match).map((p) => fakeMongoDoc({ ...p }));
    // posts.service.ts reads the ids with .lean() and the documents without it.
    return Object.assign(Promise.resolve(found), { lean: () => Promise.resolve(found) });
  });
  mockModel(t, Post, 'updateMany', async (filter: { authorId: string }, update: { $set: { author: string } }) => {
    for (const p of stored) {
      if (p.authorId !== filter.authorId) continue;
      p.author = update.$set.author;
      p.authorId = '';
    }
    return { modifiedCount: 2 };
  });
  return stored;
}

describe('asking for the link', () => {
  test('needs a login, mails a link to the account address, and says the link is short-lived', async () => {
    assert.equal((await post('/request-account-deletion')).status, 401);

    const { accessToken, user } = await registerAnn();
    const { token, mail } = await deletionToken(accessToken);

    assert.equal(mail.to, ANN.email);
    assert.match(mail.subject, /delet/i);
    assert.match(mail.text, /15 minutes/);
    // The mail says what survives, so nobody deletes an account expecting the posts to go too.
    assert.match(mail.text, /posts stay on the blog/i);
    // Both parts of the message carry the same link.
    assert.ok(mail.html, 'the mail has an HTML part');
    assert.ok(mail.html?.includes(`token=${token}`), 'the HTML part links to the same token');

    // Only the hash is stored, and the row is the deletion one.
    const [row] = await db.db.select().from(emailTokens).where(eq(emailTokens.purpose, 'delete'));
    assert.ok(row, 'a delete token row exists');
    assert.notEqual(row?.tokenHash, token, 'the token itself is not stored');
    assert.equal(row?.userId, user.id);
  });

  test('a second request within a minute is refused instead of sending another mail', async () => {
    const { accessToken } = await registerAnn();
    await deletionToken(accessToken);
    const again = await post('/request-account-deletion', undefined, accessToken);
    assert.equal(again.status, 429);
  });
});

describe('confirming', () => {
  test('deletes the account and its chats, keeps the posts without the author', async (t) => {
    const { accessToken, user } = await registerAnn();
    const stored = mockPosts(t, user.id);
    await threads.recordTurn(user.id, 'thread-1', { question: 'What is basil?', answer: 'A herb.' });
    await threads.recordTurn('another-user', 'thread-2', { question: 'And beans?', answer: 'A bean.' });

    const { token } = await deletionToken(accessToken);
    const res = await post('/confirm-account-deletion', { token });
    assert.equal(res.status, 204);

    // PostgreSQL: the user and everything that cascades from them.
    assert.equal((await db.db.select().from(users).where(eq(users.id, user.id))).length, 0);
    assert.equal((await db.db.select().from(refreshTokens).where(eq(refreshTokens.userId, user.id))).length, 0);
    assert.equal((await db.db.select().from(emailTokens).where(eq(emailTokens.userId, user.id))).length, 0);
    // The browser is not left holding a cookie for an account that is gone.
    assert.match(res.headers.get('set-cookie') ?? '', /refresh_token=;|refresh_token=""/);

    // MongoDB: their chats are gone, another user's are untouched.
    assert.equal((await threads.list(user.id)).length, 0);
    assert.equal((await threads.list('another-user')).length, 1);

    // The posts stay on the blog, without the name or the id; someone else's is untouched.
    assert.deepEqual(
      stored.map((p) => [p.author, p.authorId]),
      [[DELETED_AUTHOR, ''], [DELETED_AUTHOR, ''], ['Bob', 'someone-else']],
    );

    // And the RAG follows: the chunks are rebuilt under the new author.
    await drainIndexing();
    const mine = vectorStore.records.filter((r) => r.title !== 'Not mine');
    assert.ok(mine.length >= 2, `got ${mine.length} chunks`);
    for (const chunk of mine) {
      assert.equal(chunk.author, DELETED_AUTHOR);
      assert.equal(chunk.authorId, null);
    }
  });

  test('the token works once, and an unknown or expired one is a 400', async (t) => {
    const { accessToken, user } = await registerAnn();
    mockPosts(t, user.id);
    const { token } = await deletionToken(accessToken);

    assert.equal((await post('/confirm-account-deletion', { token })).status, 204);
    const replay = await post('/confirm-account-deletion', { token });
    assert.equal(replay.status, 400);
    assert.match((await readJson<{ message: string }>(replay)).message, /invalid or has expired/i);

    assert.equal((await post('/confirm-account-deletion', { token: 'not-a-real-token' })).status, 400);
    assert.equal((await post('/confirm-account-deletion', {})).status, 400, 'a link with no token');
  });

  test('a verification token cannot delete the account', async () => {
    const verificationMail = app.mailer.next();
    const res = await post('/register', ANN);
    assert.equal(res.status, 201);
    const { user } = await readJson<AuthBody>(res);
    const mail = await verificationMail;
    const token = mail.text.match(/verify-email\?token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(token);

    assert.equal((await post('/confirm-account-deletion', { token })).status, 400);
    assert.equal((await db.db.select().from(users).where(eq(users.id, user.id))).length, 1, 'the account is still there');
  });

  test('an interrupted run can be finished by pressing the button again', async (t) => {
    const { accessToken, user } = await registerAnn();
    const stored = mockPosts(t, user.id);
    const { token } = await deletionToken(accessToken);

    // What a crash between the MongoDB work and the PostgreSQL delete leaves: the posts are
    // already anonymized, the account and the link still exist.
    const { default: PostService } = await import('../src/modules/posts/posts.service.ts');
    assert.equal(await PostService.anonymizeAuthor(user.id), 2);
    assert.equal(stored[0]?.author, DELETED_AUTHOR);
    assert.equal((await db.db.select().from(users).where(eq(users.id, user.id))).length, 1);

    // The same link finishes the job; the step that already ran is a no-op.
    assert.equal((await post('/confirm-account-deletion', { token })).status, 204);
    assert.equal((await db.db.select().from(users).where(eq(users.id, user.id))).length, 0);
  });
});

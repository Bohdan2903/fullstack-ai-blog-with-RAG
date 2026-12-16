// Accounts with an unconfirmed email (src/modules/auth/access.ts): small AI and post limits, no
// pictures, a shared AI pool; admins and verified users are not affected. Old tokens without the
// claim count as unverified instead of failing.
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { SignJWT } from 'jose';
import { MemorySaver } from '@langchain/langgraph';
import Post from '../src/modules/posts/post.model.ts';
import { MemoryUsageRepo } from '../src/modules/ai/repos/usageRepo.ts';
import { UNVERIFIED_LIMIT_REACHED, UNVERIFIED_POOL_REACHED } from '../src/modules/ai/usageGuard.ts';
import { PICTURES_NEED_VERIFIED_EMAIL, UNVERIFIED_POSTS_LIMIT_REACHED } from '../src/modules/auth/access.ts';
import { verifyAccessToken } from '../src/modules/auth/tokens.ts';
import {
  ADMIN,
  ALICE,
  NEWBIE,
  TEST_JWT_SECRET,
  baseEnv,
  fakeMongoDoc,
  memoryWorld,
  mockModel,
  postJson,
  readJson,
  scriptedChat,
  standardScript,
  startApp,
  tokenFor,
  type TestApp,
} from './fakes.ts';

const POSTS = [{ _id: '65a000000000000000000001', author: 'Ann', title: 'Cats', content: 'Cats sleep most of the day.' }];
const STATIC_DIR = path.resolve('static');
const staticFiles = () => readdirSync(STATIC_DIR).filter((f) => f !== '.gitkeep').sort();

let app: TestApp | undefined;
let restoreEnv: (() => void) | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  restoreEnv?.();
});

async function start(env: Record<string, string> = {}) {
  restoreEnv = baseEnv(env);
  const world = await memoryWorld(POSTS);
  const chat = scriptedChat(standardScript({ relevant: true, answers: [] }));
  app = await startApp({ ...world, chatModel: chat.chatModel, checkpointer: new MemorySaver(), usage: new MemoryUsageRepo() });
  return chat;
}

const ask = async (user = NEWBIE) => postJson(app!.url, '/api/ai/ask', 'POST', { question: 'Do cats sleep?' }, await tokenFor(user));

describe('AI for unverified accounts', () => {
  test('a few requests a day each; verified users and admins keep the normal limit', async () => {
    const chat = await start({ AI_UNVERIFIED_DAILY_LIMIT: '2', AI_USER_DAILY_LIMIT: '5' });
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 200);
    const calls = chat.calls.length;
    const refused = await ask();
    assert.equal(refused.status, 429);
    assert.deepEqual(await readJson(refused), { message: UNVERIFIED_LIMIT_REACHED });
    assert.ok(Number(refused.headers.get('retry-after')) > 0);
    assert.equal(chat.calls.length, calls, 'no model call');
    for (let i = 0; i < 3; i++) assert.equal((await ask(ALICE)).status, 200);
    const unverifiedAdmin = { ...ADMIN, verified: false };
    for (let i = 0; i < 3; i++) assert.equal((await ask(unverifiedAdmin)).status, 200);
  });

  test('all unverified accounts share a pool, so throwaway sign-ups cannot use up the demo', async () => {
    await start({ AI_UNVERIFIED_DAILY_LIMIT: '3', AI_UNVERIFIED_POOL_DAILY_LIMIT: '2' });
    const others = [1, 2, 3].map((n) => ({ ...NEWBIE, id: `44444444-4444-4444-8444-00000000000${n}` }));
    assert.equal((await ask(others[0])).status, 200);
    assert.equal((await ask(others[1])).status, 200);
    const refused = await ask(others[2]);
    assert.equal(refused.status, 429);
    assert.deepEqual(await readJson(refused), { message: UNVERIFIED_POOL_REACHED });
    assert.equal((await ask(ALICE)).status, 200, 'verified users are not in the pool');
  });
});

describe('posts by unverified accounts', () => {
  test('no pictures (nothing stored), a few posts a day; edits without a picture stay allowed', async (t) => {
    await start({ UNVERIFIED_POSTS_PER_DAY: '2' });
    let today = 0;
    let countFilter: Record<string, unknown> = {};
    mockModel(t, Post, 'countDocuments', async (filter: Record<string, unknown>) => {
      countFilter = filter;
      return today;
    });
    mockModel(t, Post, 'create', async (doc: Record<string, unknown>) => fakeMongoDoc({ _id: new mongoose.Types.ObjectId(), ...doc }));
    const id = new mongoose.Types.ObjectId();
    mockModel(t, Post, 'findById', async () => fakeMongoDoc({ _id: id, author: 'Newbie', authorId: NEWBIE.id, title: 'T', content: 'C' }));
    mockModel(t, Post, 'findByIdAndUpdate', async (_id: unknown, update: { $set: object }) =>
      fakeMongoDoc({ _id: id, author: 'Newbie', authorId: NEWBIE.id, title: 'T', content: 'C', ...update.$set }),
    );
    const token = await tokenFor(NEWBIE);
    const before = staticFiles();

    const form = new FormData();
    for (const [k, v] of Object.entries({ title: 'T', content: 'C' })) form.append(k, v);
    form.append('picture', new Blob([Buffer.from('png')], { type: 'image/png' }), 'a.png');
    const withPicture = await fetch(`${app!.url}/api/posts`, { method: 'POST', body: form, headers: { authorization: `Bearer ${token}` } });
    assert.equal(withPicture.status, 403);
    assert.deepEqual(await readJson(withPicture), { message: PICTURES_NEED_VERIFIED_EMAIL });
    assert.deepEqual(staticFiles(), before, 'no file left behind');

    assert.equal((await postJson(app!.url, '/api/posts', 'POST', { title: 'T', content: 'C' }, token)).status, 201);
    assert.equal(countFilter.authorId, NEWBIE.id);
    today = 2;
    const over = await postJson(app!.url, '/api/posts', 'POST', { title: 'T', content: 'C' }, token);
    assert.equal(over.status, 429);
    assert.deepEqual(await readJson(over), { message: UNVERIFIED_POSTS_LIMIT_REACHED });
    assert.ok(Number(over.headers.get('retry-after')) > 0);

    assert.equal((await postJson(app!.url, '/api/posts', 'PUT', { _id: String(id), title: 'Edited' }, token)).status, 200);
    assert.equal((await postJson(app!.url, '/api/posts', 'POST', { title: 'T', content: 'C' }, await tokenFor(ALICE))).status, 201);
  });
});

test('a token from before the claim existed still works, as unverified', async () => {
  restoreEnv = baseEnv();
  const old = await new SignJWT({ role: 'user', name: 'Old' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(ALICE.id)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(TEST_JWT_SECRET));
  assert.deepEqual(await verifyAccessToken(old), { id: ALICE.id, role: 'user', name: 'Old', verified: false });
});

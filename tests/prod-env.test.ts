// Production secrets: which keys are pushed, which values are refused, and how the Deploy
// workflow's sync step writes SSM. Fake values and a fake parameter store only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { PROD_KEYS, selectProdValues } from '../scripts/lib/prodEnv.ts';
import { syncToSsm, type ParameterStore, type StoredParameter } from '../scripts/env-sync.ts';

const GOOD = {
  DB_URL: 'mongodb+srv://app:pw@cluster0.example.mongodb.net/',
  DATABASE_URL: 'postgresql://owner:pw@ep-cool-1.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
  JWT_SECRET: 'x'.repeat(64),
  MAIL_FROM: "Bohdan's blog <blog@example.com>",
};

function fakeStore(initial: Record<string, StoredParameter>) {
  const params = new Map(Object.entries(initial));
  const puts: { name: string; type: string }[] = [];
  const store: ParameterStore = {
    async get(names) {
      return new Map(names.filter((n) => params.has(n)).map((n) => [n, params.get(n)!]));
    },
    async put(name, value, type) {
      puts.push({ name, type });
      params.set(name, { type, value });
    },
  };
  return { store, params, puts };
}

describe('production env', () => {
  test('a copy of .env.example sends only the allowed keys; settings and local defaults stay out', () => {
    const env = { ...parseEnv(readFileSync('.env.example', 'utf8')), ...GOOD };
    const { values, ignored, problems } = selectProdValues(env);
    assert.deepEqual(problems, []);
    assert.deepEqual(values.map((v) => v.key.name), ['DB_URL', 'DATABASE_URL', 'JWT_SECRET', 'MAIL_FROM']);
    for (const name of ['LLM_PROVIDER', 'AI_DAILY_LIMIT', 'AI_MAX_TOKENS', 'PORT', 'BCRYPT_COST']) assert.ok(ignored.includes(name), name);
  });

  test('template placeholders and bad values are refused by name, never echoed', () => {
    const { values, problems } = selectProdValues({
      DB_URL: 'mongodb+srv://<user>:<password>@<cluster>.mongodb.net/',
      DATABASE_URL: 'postgresql://owner:pw@ep-cool-1-pooler.eu-central-1.aws.neon.tech/neondb',
      JWT_SECRET: 'short',
      GEMINI_API_KEY: 'CHANGE_ME',
      SMTP_PORT: 'smtp',
    });
    assert.deepEqual(values, []);
    assert.equal(problems.length, 5);
    assert.ok(problems.every((p) => !p.includes('pw@') && !p.includes('short')));
  });

  test('sync creates, updates and skips; a placeholder key missing in SSM stops it before any write', async () => {
    const { values } = selectProdValues(GOOD);
    const fake = fakeStore({
      '/posts-ai/env/DB_URL': { type: 'SecureString', value: GOOD.DB_URL },
      '/posts-ai/env/DATABASE_URL': { type: 'SecureString', value: 'CHANGE_ME' },
      '/posts-ai/env/JWT_SECRET': { type: 'SecureString', value: 'CHANGE_ME' },
    });
    assert.deepEqual(await syncToSsm(values, fake.store), [
      { name: 'DB_URL', status: 'unchanged' },
      { name: 'DATABASE_URL', status: 'updated' },
      { name: 'JWT_SECRET', status: 'updated' },
      { name: 'MAIL_FROM', status: 'created' },
    ]);
    assert.deepEqual(fake.puts, [
      { name: '/posts-ai/env/DATABASE_URL', type: 'SecureString' },
      { name: '/posts-ai/env/JWT_SECRET', type: 'SecureString' },
      { name: '/posts-ai/env/MAIL_FROM', type: 'String' },
    ]);

    const beforeApply = fakeStore({});
    await assert.rejects(syncToSsm(values, beforeApply.store), /terraform apply first/);
    assert.deepEqual(beforeApply.puts, []);
  });

  test('the Deploy workflow passes every key, and its role may write exactly these', () => {
    const names = PROD_KEYS.map((k) => k.name).sort();
    const workflow = readFileSync('.github/workflows/deploy.yml', 'utf8');
    assert.deepEqual([...workflow.matchAll(/(\w+): \$\{\{ secrets\.(\w+) \}\}/g)].map((m) => (assert.equal(m[1], m[2]), m[2])).sort(), names);
    const iam = readFileSync('infra/iam.tf', 'utf8');
    const list = /github_env_keys = \[([^\]]*)\]/.exec(iam)?.[1] ?? '';
    assert.deepEqual([...list.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort(), names);
  });
});

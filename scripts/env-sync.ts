// Deploy workflow step: copies the production values the workflow got as GitHub secrets
// (scripts/lib/prodEnv.ts) into SSM /posts-ai/env/*, where deploy.sh reads them on the server.
//   - an empty secret (unset in GitHub) changes nothing: what SSM holds stays
//   - nothing is ever deleted
//   - a placeholder key missing from SSM stops the run: `terraform apply` has not created it yet
//   - values are compared in memory and never printed; the log shows names only
// Runs on the GitHub runner with the deploy role's credentials (aws CLI); only Node built-ins.
import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { PROD_KEYS, SSM_ENV_PREFIX, selectProdValues, type ProdKey } from './lib/prodEnv.ts';

export type StoredParameter = { type: string; value: string };

export type ParameterStore = {
  get(names: string[]): Promise<Map<string, StoredParameter>>;
  put(name: string, value: string, type: string): Promise<void>;
};

export type SyncResult = { name: string; status: 'created' | 'updated' | 'unchanged' }[];

export async function syncToSsm(values: { key: ProdKey; value: string }[], store: ParameterStore): Promise<SyncResult> {
  const current = await store.get(values.map(({ key }) => SSM_ENV_PREFIX + key.name));
  // Check everything first, so a bad run writes nothing.
  const missing = values.filter(({ key }) => key.placeholder && !current.has(SSM_ENV_PREFIX + key.name)).map(({ key }) => key.name);
  if (missing.length > 0) {
    throw new Error(`Not in SSM yet: ${missing.join(', ')}. Run terraform apply first (it creates them as placeholders).`);
  }
  const result: SyncResult = [];
  for (const { key, value } of values) {
    const name = SSM_ENV_PREFIX + key.name;
    const stored = current.get(name);
    if (stored?.value === value) {
      result.push({ name: key.name, status: 'unchanged' });
      continue;
    }
    // An existing parameter keeps its type (the Terraform placeholders are SecureString).
    await store.put(name, value, stored?.type ?? (key.secure ? 'SecureString' : 'String'));
    result.push({ name: key.name, status: stored ? 'updated' : 'created' });
  }
  return result;
}

const run = promisify(execFile);

// The aws CLI with a JSON input file (mode 600, deleted at once), so values never appear in argv.
async function aws(input: object, ...args: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'env-sync-'));
  const file = join(dir, 'input.json');
  try {
    await writeFile(file, JSON.stringify(input), { mode: 0o600 });
    const { stdout } = await run('aws', [...args, '--cli-input-json', `file://${file}`, '--output', 'json'], { maxBuffer: 10 * 1024 * 1024 });
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const awsParameterStore: ParameterStore = {
  async get(names) {
    const found = new Map<string, StoredParameter>();
    for (let i = 0; i < names.length; i += 10) {
      const out = JSON.parse(await aws({ Names: names.slice(i, i + 10), WithDecryption: true }, 'ssm', 'get-parameters')) as {
        Parameters?: { Name: string; Type: string; Value: string }[];
      };
      for (const p of out.Parameters ?? []) found.set(p.Name, { type: p.Type, value: p.Value });
    }
    return found;
  },
  async put(name, value, type) {
    await aws({ Name: name, Value: value, Type: type, Overwrite: true }, 'ssm', 'put-parameter');
  },
};

async function main() {
  const env = Object.fromEntries(PROD_KEYS.map((k) => [k.name, process.env[k.name]]));
  const { values, problems } = selectProdValues(env);
  if (problems.length > 0) {
    for (const p of problems) console.log(`::error::${p} (fix the GitHub secret: npm run env:push)`);
    process.exit(1);
  }
  if (values.length === 0) {
    console.log('No production secrets set in GitHub: SSM stays as it is.');
    return;
  }
  const result = await syncToSsm(values, awsParameterStore);
  const lines = result.map((r) => `${r.name}: ${r.status}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `### SSM env\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.log(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

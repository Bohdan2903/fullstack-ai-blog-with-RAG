// npm run env:push [-- --file .env.prod] [--dry-run] [--yes] [--no-deploy]
//
// Stores the production values from .env.prod as GitHub secrets and starts the Deploy workflow,
// which copies them into SSM (scripts/env-sync.ts) and rolls out. Only the keys in
// scripts/lib/prodEnv.ts are sent; the rest of the file (settings, local defaults) is listed and
// left alone. Empty values are skipped; nothing is deleted. Values are never printed.
//
// Needs the GitHub CLI, logged in: brew install gh && gh auth login
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs, parseEnv } from 'node:util';
import { selectProdValues } from './lib/prodEnv.ts';

const { values: opts } = parseArgs({
  options: {
    file: { type: 'string', default: '.env.prod' },
    'dry-run': { type: 'boolean', default: false },
    yes: { type: 'boolean', default: false },
    'no-deploy': { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

let text: string;
try {
  text = readFileSync(opts.file, 'utf8');
} catch {
  fail(`Cannot read ${opts.file}. Copy .env.example to it and fill in the production values.`);
}

const { values, ignored, empty, problems } = selectProdValues(parseEnv(text));

console.log(`From ${opts.file}:`);
console.log(`  to GitHub secrets: ${values.map((v) => v.key.name).join(', ') || '(none)'}`);
if (empty.length) console.log(`  empty, left as they are: ${empty.join(', ')}`);
if (ignored.length) {
  console.log(`  not sent (settings are in infra/variables.tf, the rest is local): ${ignored.join(', ')}`);
}
if (problems.length) fail(`\nFix these first, nothing was sent:\n${problems.map((p) => `  ${p}`).join('\n')}`);
if (values.length === 0) fail('\nNothing to send.');
if (opts['dry-run']) process.exit(0);

function gh(args: string[], input?: string): string {
  try {
    return execFileSync('gh', args, { input, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === 'ENOENT') fail('The GitHub CLI is not installed: brew install gh && gh auth login');
    fail(`gh ${args.slice(0, 2).join(' ')} failed: ${(e.stderr ?? e.message).trim()}`);
  }
}

// The canonical name (the remote may still use the repository's old name).
const repo = gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();
const deploy = !opts['no-deploy'];

if (!opts.yes) {
  if (!process.stdin.isTTY) fail('Not a terminal: pass --yes to confirm.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nSet ${values.length} secrets in ${repo}${deploy ? ' and start the Deploy workflow' : ''}? [y/N] `);
  rl.close();
  if (answer.trim().toLowerCase() !== 'y') fail('Cancelled, nothing was sent.');
}

// The value goes through stdin, never argv.
for (const { key, value } of values) {
  gh(['secret', 'set', key.name, '--repo', repo], value);
  console.log(`  set ${key.name}`);
}

if (deploy) {
  gh(['workflow', 'run', 'deploy.yml', '--repo', repo, '--ref', 'master']);
  console.log(`\nDeploy started: it copies the secrets into SSM, then rolls out. Follow it with: gh run watch --repo ${repo}`);
} else {
  console.log('\nSecrets set. They reach the server with the next deploy (merge to master, or: gh workflow run deploy.yml).');
}

// The production values that live as GitHub secrets and reach the server through SSM:
//   .env.prod --(npm run env:push)--> GitHub secrets --(Deploy workflow, sync step)--> SSM /posts-ai/env/*
// Only these keys travel that way. Settings (AI limits, model, APP_URL, storage) are Terraform's
// (infra/variables.tf app_settings, infra/ssm.tf): pushing them would fight Terraform, and the
// defaults copied from .env.example (LLM_PROVIDER=anthropic, higher AI limits) would break prod.
//
// Keep in step with: the secrets the Deploy workflow passes (.github/workflows/deploy.yml) and the
// parameters its role may write (github_env_keys in infra/iam.tf). tests/prod-env.test.ts checks.

export type ProdKey = {
  name: string;
  // SecureString in SSM. The rest are plain String (they are not secret, and readable in the console).
  secure: boolean;
  // Terraform creates it as a CHANGE_ME placeholder (var.app_secrets). Writing it before
  // `terraform apply` would make the apply fail on "parameter already exists".
  placeholder?: boolean;
  check?: (value: string) => string | undefined;
};

export const PROD_KEYS: readonly ProdKey[] = [
  { name: 'DB_URL', secure: true, placeholder: true, check: (v) => (/^mongodb(\+srv)?:\/\//.test(v) ? undefined : 'must start with mongodb:// or mongodb+srv://') },
  { name: 'GEMINI_API_KEY', secure: true, placeholder: true },
  {
    name: 'DATABASE_URL',
    secure: true,
    placeholder: true,
    check: (v) => {
      if (!/^postgres(ql)?:\/\//.test(v)) return 'must start with postgres:// or postgresql://';
      if (/@[^/]*-pooler\./.test(v)) return 'is the pooled Neon address (-pooler); use the direct one (Connect, pooling off)';
      if (/@(localhost|127\.0\.0\.1)[:/]/.test(v)) return 'points at localhost';
      return undefined;
    },
  },
  { name: 'JWT_SECRET', secure: true, placeholder: true, check: (v) => (v.length >= 32 ? undefined : 'must be at least 32 characters (openssl rand -base64 48)') },
  { name: 'ANTHROPIC_API_KEY', secure: true },
  { name: 'SMTP_HOST', secure: false },
  { name: 'SMTP_PORT', secure: false, check: (v) => (/^\d{2,5}$/.test(v) ? undefined : 'must be a port number') },
  { name: 'SMTP_USER', secure: false },
  { name: 'SMTP_PASS', secure: true },
  { name: 'MAIL_FROM', secure: false },
  { name: 'GOOGLE_CLIENT_ID', secure: false },
  { name: 'GOOGLE_CLIENT_SECRET', secure: true },
];

export const SSM_ENV_PREFIX = '/posts-ai/env/';

// Values still holding a template placeholder: CHANGE_ME, or <user>-style tokens. "Name <a@b.c>"
// in MAIL_FROM is a real value, so a token with an @ in it is fine.
export function placeholderProblem(value: string): string | undefined {
  if (/CHANGE_ME/.test(value)) return 'is still CHANGE_ME';
  if (/<[^<>@\s]*>/.test(value)) return 'still has a <placeholder>';
  return undefined;
}

export type Selection = {
  // Allowed keys with a value, in PROD_KEYS order.
  values: { key: ProdKey; value: string }[];
  // Keys with a value that are not pushed (settings, local-only keys, typos).
  ignored: string[];
  // Allowed keys left empty: nothing happens to them, whatever SSM holds stays.
  empty: string[];
  // "NAME: what is wrong", never the value.
  problems: string[];
};

export function selectProdValues(env: Record<string, string | undefined>): Selection {
  const allowed = new Map(PROD_KEYS.map((k) => [k.name, k]));
  const selection: Selection = { values: [], ignored: [], empty: [], problems: [] };
  for (const [name, raw] of Object.entries(env)) {
    if (!allowed.has(name) && (raw ?? '').trim() !== '') selection.ignored.push(name);
  }
  for (const key of PROD_KEYS) {
    const value = (env[key.name] ?? '').trim();
    if (value === '') {
      selection.empty.push(key.name);
      continue;
    }
    const problem = placeholderProblem(value) ?? key.check?.(value);
    if (problem) selection.problems.push(`${key.name} ${problem}`);
    else selection.values.push({ key, value });
  }
  selection.ignored.sort();
  return selection;
}

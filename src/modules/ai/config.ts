// Reads AI settings from env at call time (not at import), so tests can change them.

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isNaN(n) ? fallback : n;
}

// LLM provider: "anthropic" (Claude, default) or "gemini" (Google AI Studio, has a free tier).
export const PROVIDERS = ['anthropic', 'gemini'] as const;
export type Provider = (typeof PROVIDERS)[number];

function provider(): Provider {
  const raw = (process.env.LLM_PROVIDER || 'anthropic').trim().toLowerCase();
  return (PROVIDERS as readonly string[]).includes(raw) ? (raw as Provider) : 'anthropic';
}

export function getConfig() {
  const llmProvider = provider();
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY || '';
  const geminiApiKey = process.env.GEMINI_API_KEY || '';
  const anthropicModel = process.env.ANTHROPIC_MODEL || 'claude-opus-5-5';
  const geminiModel = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
  return {
    provider: llmProvider,
    anthropicApiKey,
    geminiApiKey,
    // Key and model of the selected provider.
    apiKey: llmProvider === 'gemini' ? geminiApiKey : anthropicApiKey,
    model: llmProvider === 'gemini' ? geminiModel : anthropicModel,
    embeddingModel: process.env.AI_EMBEDDING_MODEL || 'Xenova/all-MiniLM-L6-v2',
    embeddingDims: 384,
    vectorIndex: process.env.AI_VECTOR_INDEX || 'post_chunks_vector_index',
    chunkSize: int('AI_CHUNK_SIZE', 800),
    chunkOverlap: int('AI_CHUNK_OVERLAP', 100),
    topK: int('RAG_TOP_K', 4),
    maxSteps: int('AI_MAX_STEPS', 4),
    maxTokens: int('AI_MAX_TOKENS', 16000),
    // Earlier user turns of a thread sent to the answer model. The checkpointer keeps them all;
    // this caps what each call pays for.
    historyTurns: Math.max(1, int('AI_HISTORY_TURNS', 10)),
    // Requests per minute per client IP on the routes that call a model. 0 turns the limit off.
    rateLimitPerMinute: Math.max(0, int('AI_RATE_LIMIT_PER_MINUTE', 20)),
    // Search needs no model, but each request embeds the query on the CPU and scans the vector
    // index: requests per minute per client IP. 0 turns the limit off.
    searchRateLimitPerMinute: Math.max(0, int('AI_SEARCH_RATE_LIMIT_PER_MINUTE', 30)),
    // Spending guards on the routes that call a model (usageGuard.ts):
    // AI_ENABLED=false pauses them (503) even with a key set; posts and search keep working.
    aiEnabled: (process.env.AI_ENABLED ?? '').trim().toLowerCase() !== 'false',
    // Model-calling requests per UTC day for the whole app, counted in MongoDB. 0 turns it off.
    dailyLimit: Math.max(0, int('AI_DAILY_LIMIT', 200)),
    // Model-calling requests per UTC day for one user, so one account cannot use up the app-wide
    // limit. 0 turns it off.
    userDailyLimit: Math.max(0, int('AI_USER_DAILY_LIMIT', 30)),
    // Accounts with an unconfirmed email (auth/access.ts): requests a day for each, and for all of
    // them together, so throwaway sign-ups cannot use up the app-wide limit. 0 turns either off.
    unverifiedDailyLimit: Math.max(0, int('AI_UNVERIFIED_DAILY_LIMIT', 3)),
    unverifiedPoolDailyLimit: Math.max(0, int('AI_UNVERIFIED_POOL_DAILY_LIMIT', 30)),
    // After the provider answers 429 (rate limit or used-up free quota), model routes answer 429
    // themselves for this long instead of sending requests that would be refused.
    quotaCooldownSeconds: Math.max(0, int('AI_QUOTA_COOLDOWN_SECONDS', 300)),
  };
}

export type AiConfig = ReturnType<typeof getConfig>;

// True when the selected provider has its API key.
export function isAiConfigured(): boolean {
  return Boolean(getConfig().apiKey);
}

export const CHUNK_COLLECTION = 'post_chunks';

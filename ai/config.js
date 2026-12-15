// Reads AI settings from env at call time (not at import), so tests can change them.

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isNaN(n) ? fallback : n;
}

// LLM provider: "anthropic" (Claude, default) or "gemini" (Google AI Studio, has a free tier).
export const PROVIDERS = ['anthropic', 'gemini'];

function provider() {
  const raw = (process.env.LLM_PROVIDER || 'anthropic').trim().toLowerCase();
  return PROVIDERS.includes(raw) ? raw : 'anthropic';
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
  };
}

// True when the selected provider has its API key.
export function isAiConfigured() {
  return Boolean(getConfig().apiKey);
}

export const CHUNK_COLLECTION = 'post_chunks';

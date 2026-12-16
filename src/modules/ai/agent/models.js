import { ChatAnthropic } from '@langchain/anthropic';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { getConfig } from '../config.ts';

// LangChain chat model for the selected provider (LLM_PROVIDER). One instance per call: cheap to
// build, and it reads the key at request time. The graph only uses invoke, bindTools and
// withStructuredOutput(schema, { method: 'jsonSchema' }), which both providers support natively.
//
// Claude Opus 5.5 rules (see docs/ai/TECH_NOTES.md): no temperature/topP/topK, no thinking option,
// no forced tool_choice; depth is set with outputConfig.effort.
// Gemini: effort has no equivalent and is ignored; structured output uses responseSchema.
//
// clientOptions is a seam for tests (e.g. a fetch that records the request body); Anthropic only.
export function createChatModel({ effort = 'medium', clientOptions } = {}) {
  const cfg = getConfig();
  if (cfg.provider === 'gemini') {
    return new ChatGoogleGenerativeAI({
      model: cfg.model,
      apiKey: cfg.geminiApiKey || undefined,
      maxOutputTokens: cfg.maxTokens,
      // Free-tier limits are per minute: retrying for minutes (LangChain's default is 6 retries)
      // only makes the request hang. Fail fast and let the API answer 429.
      maxRetries: 1,
    });
  }
  return new ChatAnthropic({
    model: cfg.model,
    maxTokens: cfg.maxTokens,
    apiKey: cfg.anthropicApiKey || undefined,
    outputConfig: { effort },
    maxRetries: 2,
    ...(clientOptions ? { clientOptions } : {}),
  });
}

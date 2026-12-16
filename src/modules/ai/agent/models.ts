import { ChatAnthropic } from '@langchain/anthropic';
import type { AnthropicInput } from '@langchain/anthropic';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { getConfig } from '../config.ts';

export type Effort = 'low' | 'medium' | 'high';

export interface ChatModelOptions {
  effort?: Effort;
  // A seam for tests (e.g. a fetch that records the request body); Anthropic only.
  clientOptions?: AnthropicInput['clientOptions'];
}

// What the graph needs from a chat model: a LangChain chat model (invoke, bindTools,
// withStructuredOutput). Tests pass scripted fakes with the same methods.
export type ChatModel = BaseChatModel;
export type ChatModelFactory = (options?: ChatModelOptions) => ChatModel;

// LangChain chat model for the selected provider (LLM_PROVIDER). One instance per call: cheap to
// build, and it reads the key at request time. The graph only uses invoke, bindTools and
// withStructuredOutput(schema, { method: 'jsonSchema' }), which both providers support natively.
//
// Claude Opus 5.5 rules (see docs/ai/TECH_NOTES.md): no temperature/topP/topK, no thinking option,
// no forced tool_choice; depth is set with outputConfig.effort.
// Gemini: effort has no equivalent and is ignored; structured output uses responseSchema.
export const createChatModel: ChatModelFactory = ({ effort = 'medium', clientOptions } = {}) => {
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
};

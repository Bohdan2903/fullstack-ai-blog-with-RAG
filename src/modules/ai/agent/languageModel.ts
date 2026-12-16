import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { LanguageModel } from 'ai';
import { getConfig } from '../config.ts';

// Vercel AI SDK model for the one-shot actions (summary, tags), for the selected provider.
// The key is passed explicitly, so only GEMINI_API_KEY / ANTHROPIC_API_KEY need to be set.
export function createLanguageModel(): LanguageModel {
  const cfg = getConfig();
  if (cfg.provider === 'gemini') {
    return createGoogleGenerativeAI({ apiKey: cfg.geminiApiKey })(cfg.model);
  }
  return createAnthropic({ apiKey: cfg.anthropicApiKey })(cfg.model);
}

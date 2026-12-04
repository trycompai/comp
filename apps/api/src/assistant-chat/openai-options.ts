import type { OpenAIResponsesProviderOptions } from '@ai-sdk/openai';

// Use a supported reasoning model for multi-step Responses API calls.
export const ASSISTANT_OPENAI_MODEL = 'gpt-5.5';

export const ASSISTANT_OPENAI_PROVIDER_OPTIONS = {
  openai: {
    store: false,
  } satisfies OpenAIResponsesProviderOptions,
};

import {
  ASSISTANT_OPENAI_MODEL,
  ASSISTANT_OPENAI_PROVIDER_OPTIONS,
} from './openai-options';

describe('ASSISTANT_OPENAI_PROVIDER_OPTIONS', () => {
  it('disables stored Responses API item references for assistant chat', () => {
    expect(ASSISTANT_OPENAI_PROVIDER_OPTIONS.openai.store).toBe(false);
  });

  it('uses gpt-5.5, not gpt-5 (shut down Dec 11, 2026)', () => {
    expect(ASSISTANT_OPENAI_MODEL).toBe('gpt-5.5');
  });
});

import { PARSING_MODEL } from './constants';

describe('PARSING_MODEL', () => {
  it('uses gpt-5.6-terra, not gpt-5-mini (shut down Dec 11, 2026)', () => {
    expect(PARSING_MODEL).toBe('gpt-5.6-terra');
  });
});

import { describe, expect, it } from 'vitest';
import { parseAuthCallback } from './auth-callback';

const expectedState = 'agent-state';

function parse(query: string) {
  return parseAuthCallback({
    url: new URL(`http://localhost/auth-callback?${query}`),
    expectedState,
  });
}

describe('parseAuthCallback', () => {
  it('returns the code when the state matches', () => {
    expect(parse('code=code-1&state=agent-state')).toEqual({ kind: 'code', code: 'code-1' });
  });

  // Cancel on the portal must end the pending sign-in at once, with no token.
  it('ends the flow without a code when the portal reports a cancel', () => {
    expect(parse('error=cancelled&state=agent-state')).toEqual({ kind: 'cancelled' });
  });

  it('never treats a cancel as success, even with a code', () => {
    expect(parse('error=cancelled&code=code-1&state=agent-state')).toEqual({ kind: 'cancelled' });
  });

  // Anyone can send the browser to this port; only the agent's own sign-in may cancel it.
  it('ignores a cancel with a wrong state', () => {
    expect(parse('error=cancelled&state=other')).toMatchObject({ kind: 'invalid', endsFlow: false });
    expect(parse('error=cancelled')).toMatchObject({ kind: 'invalid', endsFlow: false });
  });

  it('rejects a code with a wrong state', () => {
    expect(parse('code=code-1&state=other')).toMatchObject({ kind: 'invalid', endsFlow: true });
  });
});

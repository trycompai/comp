import { beforeAll, describe, expect, it, vi } from 'vitest';

describe('verifyUnsubscribeToken', () => {
  let mod: typeof import('./unsubscribe');

  beforeAll(async () => {
    vi.stubEnv('UNSUBSCRIBE_SECRET', 'test-secret');
    vi.resetModules();
    mod = await import('./unsubscribe');
  });

  it('accepts the token for the same email', () => {
    const token = mod.generateUnsubscribeToken('a@corp.com');
    expect(mod.verifyUnsubscribeToken('a@corp.com', token)).toBe(true);
  });

  it('rejects a token for another email', () => {
    const token = mod.generateUnsubscribeToken('a@corp.com');
    expect(mod.verifyUnsubscribeToken('b@corp.com', token)).toBe(false);
  });

  it('rejects tokens of a different length without throwing', () => {
    expect(mod.verifyUnsubscribeToken('a@corp.com', 'short')).toBe(false);
    expect(mod.verifyUnsubscribeToken('a@corp.com', 'é'.repeat(43))).toBe(false);
  });

  it('no longer exports a URL builder that mints tokens', () => {
    expect('getUnsubscribeUrl' in mod).toBe(false);
  });
});

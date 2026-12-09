import { afterEach, describe, expect, it, vi } from 'vitest';
import { logoDevUrl } from './logo-dev';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('logoDevUrl (app)', () => {
  it('adds the public token from the env', () => {
    vi.stubEnv('NEXT_PUBLIC_LOGO_DEV_TOKEN', 'pk_test');
    expect(logoDevUrl({ domain: 'github.com', format: 'png', retina: true })).toBe(
      'https://img.logo.dev/github.com?token=pk_test&format=png&retina=true',
    );
  });

  it('omits the token when the env is empty', () => {
    vi.stubEnv('NEXT_PUBLIC_LOGO_DEV_TOKEN', '');
    vi.stubEnv('LOGO_DEV_TOKEN', '');
    expect(logoDevUrl({ domain: 'github.com' })).toBe('https://img.logo.dev/github.com');
  });
});

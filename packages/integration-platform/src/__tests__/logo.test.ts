import { afterEach, describe, expect, it } from 'bun:test';
import { logoDevUrl } from '../logo';

const saved = {
  server: process.env.LOGO_DEV_TOKEN,
  client: process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN,
};

afterEach(() => {
  process.env.LOGO_DEV_TOKEN = saved.server;
  process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN = saved.client;
  if (saved.server === undefined) delete process.env.LOGO_DEV_TOKEN;
  if (saved.client === undefined) delete process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN;
});

describe('logoDevUrl', () => {
  it('omits the token when no env var is set', () => {
    delete process.env.LOGO_DEV_TOKEN;
    delete process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN;
    expect(logoDevUrl({ domain: 'github.com' })).toBe('https://img.logo.dev/github.com');
  });

  it('uses the server token first', () => {
    process.env.LOGO_DEV_TOKEN = 'server';
    process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN = 'client';
    expect(logoDevUrl({ domain: 'github.com', size: 64 })).toBe(
      'https://img.logo.dev/github.com?token=server&size=64',
    );
  });

  it('falls back to the public token and keeps extra params', () => {
    delete process.env.LOGO_DEV_TOKEN;
    process.env.NEXT_PUBLIC_LOGO_DEV_TOKEN = 'client';
    expect(logoDevUrl({ domain: 'google.com', format: 'png', retina: true })).toBe(
      'https://img.logo.dev/google.com?token=client&format=png&retina=true',
    );
  });

  it('prefers an explicit token over the env', () => {
    process.env.LOGO_DEV_TOKEN = 'server';
    expect(logoDevUrl({ domain: 'github.com', token: 'inlined' })).toBe(
      'https://img.logo.dev/github.com?token=inlined',
    );
  });
});

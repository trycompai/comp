import { afterEach, describe, expect, it } from 'bun:test';
import { isIP } from 'node:net';
import {
  ALLOWED_PRIVATE_NETWORKS_ENV,
  parseAllowedPrivateNetworks,
} from '../allowed-private-networks';
import { resetDestinationGuard } from '../public-destination';
import { BlockedDestinationError, fetchPublic } from '../public-fetch';

const originalFetch = globalThis.fetch;
const originalEnv = process.env[ALLOWED_PRIVATE_NETWORKS_ENV];

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEnv === undefined) delete process.env[ALLOWED_PRIVATE_NETWORKS_ENV];
  else process.env[ALLOWED_PRIVATE_NETWORKS_ENV] = originalEnv;
  resetDestinationGuard();
});

function recordFetch(): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return urls;
}

function allow(value: string) {
  process.env[ALLOWED_PRIVATE_NETWORKS_ENV] = value;
  resetDestinationGuard();
}

describe('operator-allowed private networks', () => {
  it('parses CIDRs and single addresses and skips invalid entries', () => {
    expect(
      parseAllowedPrivateNetworks({ value: '192.168.1.0/24, 10.0.0.5,fd00::/8,bad,10.0.0.0/40', isIP }),
    ).toEqual([
      { address: '192.168.1.0', prefix: 24, family: 'ipv4' },
      { address: '10.0.0.5', prefix: 32, family: 'ipv4' },
      { address: 'fd00::', prefix: 8, family: 'ipv6' },
    ]);
  });

  it('refuses a private host when no network is allowed', async () => {
    const urls = recordFetch();
    await expect(fetchPublic({ input: 'https://192.168.1.1/api' })).rejects.toBeInstanceOf(
      BlockedDestinationError,
    );
    expect(urls).toEqual([]);
  });

  it('reaches a private host inside a network the operator allowed', async () => {
    allow('192.168.1.0/24');
    const urls = recordFetch();
    await fetchPublic({ input: 'https://192.168.1.1/api' });
    expect(urls).toEqual(['https://192.168.1.1/api']);
  });

  it('still refuses private hosts outside the allowed network', async () => {
    allow('192.168.1.0/24');
    const urls = recordFetch();
    await expect(fetchPublic({ input: 'http://169.254.169.254/latest' })).rejects.toBeInstanceOf(
      BlockedDestinationError,
    );
    await expect(fetchPublic({ input: 'https://192.168.2.1/api' })).rejects.toBeInstanceOf(
      BlockedDestinationError,
    );
    expect(urls).toEqual([]);
  });
});

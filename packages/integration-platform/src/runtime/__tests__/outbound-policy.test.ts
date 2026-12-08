import { afterEach, describe, expect, it } from 'bun:test';
import type { IntegrationManifest } from '../../types';
import { createCheckContext } from '../check-context';
import { interpretDeclarativeCheck } from '../../dsl/interpreter';
import { BlockedDestinationError, fetchPublic } from '../public-fetch';
import { usePublicDns } from './public-dns';

usePublicDns({
  'internal.example.com': [{ address: '10.0.0.5', family: 4 }],
  'rebind.example.com': [
    { address: '93.184.215.14', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ],
});

const originalFetch = globalThis.fetch;
const VENDOR_ORIGIN = 'https://api.vendor.com';
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Call = { url: string; headers: Headers };

function recordFetch(respond: (url: string) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: new Headers(init?.headers) });
    return respond(url);
  }) as typeof fetch;
  return calls;
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { Location: location } });

function makeCtx(baseUrl: string) {
  const manifest: IntegrationManifest = {
    id: 'dyn',
    name: 'Dyn',
    description: 'test',
    category: 'Infrastructure',
    logoUrl: 'https://example.com/logo.png',
    auth: { type: 'api_key', config: { in: 'header', name: 'X-Api-Key' } },
    baseUrl,
    capabilities: ['checks'],
    isActive: true,
  };
  return createCheckContext({
    manifest,
    credentials: { api_key: 'secret-key' },
    connectionId: 'conn_1',
    organizationId: 'org_1',
  }).ctx;
}

describe('public destination policy', () => {
  for (const base of [
    'http://127.0.0.1:8080',
    'http://10.1.2.3',
    'http://169.254.169.254',
    'http://[::1]',
    'http://172.16.0.1',
    'http://192.168.1.1',
    'http://100.64.0.1',
    'http://[fd00::1]',
    'http://[fe80::1]',
    'http://0.0.0.0',
    'http://localhost:3000',
    'http://metadata.google.internal',
    'http://internal.example.com',
    'http://rebind.example.com',
  ]) {
    it(`refuses ${base} without sending a request`, async () => {
      const calls = recordFetch(() => json({}));
      const ctx = makeCtx(base);
      await expect(ctx.fetch('/latest/meta-data')).rejects.toBeInstanceOf(
        BlockedDestinationError,
      );
      expect(calls).toHaveLength(0);
    });
  }

  it('refuses non-http schemes', async () => {
    const calls = recordFetch(() => json({}));
    await expect(fetchPublic({ input: 'file:///etc/passwd' })).rejects.toBeInstanceOf(
      BlockedDestinationError,
    );
    expect(calls).toHaveLength(0);
  });

  it('refuses an absolute path that replaces a public base with a private host', async () => {
    const calls = recordFetch(() => json({}));
    const ctx = makeCtx('https://api.vendor.com');
    await expect(ctx.fetch('http://169.254.169.254/latest')).rejects.toBeInstanceOf(
      BlockedDestinationError,
    );
    expect(calls).toHaveLength(0);
  });

  it('keeps working for a public host', async () => {
    const calls = recordFetch(() => json({ ok: true }));
    const ctx = makeCtx('https://api.vendor.com');
    expect(await ctx.fetch('/v1/thing')).toEqual({ ok: true });
    expect(calls[0]?.headers.get('X-Api-Key')).toBe('secret-key');
  });
});

describe('redirects', () => {
  it('refuses a public endpoint that redirects to a private address', async () => {
    const calls = recordFetch((url) =>
      new URL(url).origin === VENDOR_ORIGIN ? redirect('http://169.254.169.254/latest') : json({}),
    );
    const ctx = makeCtx('https://api.vendor.com');
    await expect(ctx.fetch('/v1/thing')).rejects.toThrow();
    expect(calls.map((c) => c.url)).toEqual(['https://api.vendor.com/v1/thing']);
  });

  it('refuses a cross-origin redirect from a helper and sends nothing there', async () => {
    const calls = recordFetch((url) =>
      new URL(url).origin === VENDOR_ORIGIN ? redirect('https://attacker.com/x') : json({}),
    );
    const ctx = makeCtx('https://api.vendor.com');
    await expect(ctx.fetch('/v1/thing')).rejects.toThrow(/another origin/);
    expect(calls).toHaveLength(1);
  });

  it('follows a same-origin redirect with credentials', async () => {
    const calls = recordFetch((url) =>
      url.endsWith('/old') ? redirect('/new', 301) : json({ moved: true }),
    );
    const ctx = makeCtx('https://api.vendor.com');
    expect(await ctx.fetch('/old')).toEqual({ moved: true });
    expect(calls[1]?.url).toBe('https://api.vendor.com/new');
    expect(calls[1]?.headers.get('X-Api-Key')).toBe('secret-key');
  });

  it('strips credentials when a code-step fetch is redirected cross-origin', async () => {
    const calls = recordFetch((url) =>
      new URL(url).origin === VENDOR_ORIGIN ? redirect('https://cdn.other.com/file') : json({}),
    );
    await fetchPublic({
      input: 'https://api.vendor.com/download',
      init: { headers: { Authorization: 'Bearer t', Accept: 'application/json' } },
      allowCrossOriginRedirect: true,
    });
    expect(calls[1]?.url).toBe('https://cdn.other.com/file');
    expect(calls[1]?.headers.get('Authorization')).toBeNull();
    expect(calls[1]?.headers.get('Accept')).toBe('application/json');
  });
});

describe('pagination', () => {
  it('refuses a cursor URL on another origin and sends no credentials there', async () => {
    const calls = recordFetch(() =>
      json({ data: [{ id: 1 }], next_cursor: 'https://attacker.com/steal' }),
    );
    const ctx = makeCtx('https://api.vendor.com');
    await expect(ctx.fetchWithCursor('/items')).rejects.toThrow(/another origin/);
    expect(calls.every((c) => new URL(c.url).origin === 'https://api.vendor.com')).toBe(true);
  });

  it('refuses a Link next URL on another origin', async () => {
    const calls = recordFetch(() =>
      json([{ id: 1 }], { Link: '<http://10.0.0.1/page2>; rel="next"' }),
    );
    const ctx = makeCtx('https://api.vendor.com');
    await expect(ctx.fetchWithLinkHeader('/items')).rejects.toThrow(/another origin/);
    expect(calls).toHaveLength(1);
  });

  it('follows same-origin cursor and Link pagination', async () => {
    recordFetch((url) =>
      url.includes('page=2') || url.includes('cursor=c2')
        ? json({ data: [{ id: 2 }] })
        : json({ data: [{ id: 1 }], next_cursor: 'https://api.vendor.com/items?cursor=c2' }),
    );
    const ctx = makeCtx('https://api.vendor.com');
    expect(await ctx.fetchWithCursor('/items')).toEqual([{ id: 1 }, { id: 2 }]);

    recordFetch((url) =>
      url.includes('page=2')
        ? json([{ id: 2 }])
        : json([{ id: 1 }], { Link: '<https://api.vendor.com/items?page=2>; rel="next"' }),
    );
    expect(await ctx.fetchWithLinkHeader('/items')).toEqual([{ id: 1 }, { id: 2 }]);
  });
});

describe('code steps', () => {
  it('routes the fetch a code step calls through the destination policy', async () => {
    const calls = recordFetch(() => json({}));
    const ctx = makeCtx('https://api.vendor.com');
    const check = interpretDeclarativeCheck({
      id: 'c',
      name: 'c',
      description: 'c',
      definition: {
        steps: [{ type: 'code', code: "await fetch('http://169.254.169.254/latest');" }],
      },
    });
    await expect(check.run(ctx)).rejects.toBeInstanceOf(BlockedDestinationError);
    expect(calls).toHaveLength(0);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: { NEXT_PUBLIC_API_URL: 'http://api.test' } }));

const mockHeaders = vi.fn();
vi.mock('next/headers', () => ({ headers: () => mockHeaders() }));

const { ApiClient } = await import('./api-client');
const { serverApi } = await import('./api-server');

describe('ApiClient organization context', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  const sentOrganization = async (
    request: (client: InstanceType<typeof ApiClient>) => Promise<unknown>,
  ): Promise<string | undefined> => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    await request(new ApiClient());
    return new Headers(fetchMock.mock.calls[0][1].headers).get('x-organization-id') ?? undefined;
  };

  it('acts on the organization in the page URL, not the session default', async () => {
    window.history.replaceState(null, '', '/org_b2/people?tab=all');
    expect(await sentOrganization((client) => client.post('/v1/people', {}))).toBe('org_b2');
    expect(await sentOrganization((client) => client.raw('/v1/people/export'))).toBe('org_b2');
  });

  it('keeps an organization the caller names', async () => {
    window.history.replaceState(null, '', '/org_b2/people');
    expect(await sentOrganization((client) => client.get('/v1/people', 'org_a1'))).toBe('org_a1');
    expect(
      await sentOrganization((client) =>
        client.call('/v1/people', { headers: { 'x-organization-id': 'org_c3' } }),
      ),
    ).toBe('org_c3');
  });

  it('sends none outside an organization URL', async () => {
    window.history.replaceState(null, '', '/setup');
    expect(await sentOrganization((client) => client.get('/v1/people'))).toBeUndefined();
  });
});

describe('serverApi organization context', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the organization the proxy read from the page URL', async () => {
    mockHeaders.mockResolvedValue(
      new Headers({ cookie: 'session=test', 'x-url-organization-id': 'org_b2' }),
    );
    const fetchMock = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetchMock);

    await serverApi.post('/v1/people', {});

    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'X-Organization-Id': 'org_b2' });
  });

  it('leaves the session default outside an organization URL', async () => {
    mockHeaders.mockResolvedValue(new Headers({ cookie: 'session=test' }));
    const fetchMock = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetchMock);

    await serverApi.get('/v1/people');

    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty('X-Organization-Id');
  });
});

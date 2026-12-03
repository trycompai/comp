const mockAdoptLegacyRefreshToken = jest.fn();

jest.mock('better-auth/api', () => ({
  APIError: class APIError extends Error {},
  getSessionFromCtx: jest.fn(),
}));

jest.mock('./mcp-refresh-adoption', () => ({
  adoptLegacyRefreshToken: (...args: unknown[]) =>
    mockAdoptLegacyRefreshToken(...args),
}));

import { mcpOAuthBeforeHook } from './mcp-oauth-hooks';

const runHook = mcpOAuthBeforeHook as unknown as (
  ctx: unknown,
) => Promise<{ context: { query: Record<string, unknown> } } | undefined>;

beforeEach(() => {
  jest.clearAllMocks();
  mockAdoptLegacyRefreshToken.mockResolvedValue(true);
});

describe('authorize requests', () => {
  it('returns the consent prompt and keeps every other parameter', async () => {
    const result = await runHook({
      path: '/oauth2/authorize',
      query: {
        client_id: 'local-gram-client',
        redirect_uri: 'http://localhost:9876/callback',
        scope: 'openid offline_access',
        state: 'xyz',
      },
    });

    expect(result).toEqual({
      context: {
        query: {
          client_id: 'local-gram-client',
          redirect_uri: 'http://localhost:9876/callback',
          scope: 'openid offline_access',
          state: 'xyz',
          prompt: 'consent',
        },
      },
    });
  });

  it('replaces a prompt the client sent, as the 1.6 hook did', async () => {
    const result = await runHook({
      path: '/oauth2/authorize',
      query: { client_id: 'c', prompt: 'login' },
    });

    expect(result).toEqual({
      context: { query: { client_id: 'c', prompt: 'consent' } },
    });
  });

  it('adds the prompt when the request has no query object', async () => {
    const result = await runHook({ path: '/oauth2/authorize' });

    expect(result).toEqual({ context: { query: { prompt: 'consent' } } });
  });

  it('does not mutate the context it was given', async () => {
    const ctx = { path: '/oauth2/authorize', query: { client_id: 'c' } };

    await runHook(ctx);

    // better-auth merges only the returned patch (runBeforeHooks in
    // better-auth dist/api/dispatch.mjs), so mutation would be lost.
    expect(ctx.query).toEqual({ client_id: 'c' });
  });

  it.each([
    [
      'the consent endpoint resumes the flow',
      { accept: true, oauth_query: 'client_id=c' },
    ],
    [
      'the continue endpoint resumes the flow',
      { postLogin: true, oauth_query: 'client_id=c' },
    ],
  ])(
    'leaves a signed-query continuation alone when %s',
    async (_label, body) => {
      // These re-enter authorize through dispatchAuthEndpoint, which runs this
      // hook again; the consent prompt was already dropped for the continuation.
      const result = await runHook({
        path: '/oauth2/authorize',
        method: 'POST',
        body,
        query: { client_id: 'c' },
      });

      expect(result).toBeUndefined();
    },
  );

  it('still forces the prompt on an authorize POST without a signed query', async () => {
    const result = await runHook({
      path: '/oauth2/authorize',
      method: 'POST',
      body: { client_id: 'c', response_type: 'code' },
      query: { client_id: 'c' },
    });

    expect(result).toEqual({
      context: { query: { client_id: 'c', prompt: 'consent' } },
    });
  });
});

describe('paths that need nothing', () => {
  it.each([
    ['/oauth2/consent', { oauth_query: 'client_id=c&sig=s' }],
    ['/oauth2/register', { redirect_uris: ['http://localhost/cb'] }],
    ['/oauth2/continue', {}],
    ['/mcp/get-session', {}],
  ])('does not touch %s', async (path, body) => {
    const result = await runHook({ path, body, query: { client_id: 'c' } });

    expect(result).toBeUndefined();
    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });
});

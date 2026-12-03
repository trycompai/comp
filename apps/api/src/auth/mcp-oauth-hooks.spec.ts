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

interface HookPatch {
  context: { body?: Record<string, unknown>; query?: Record<string, unknown> };
}

const runHook = mcpOAuthBeforeHook as unknown as (
  ctx: unknown,
) => Promise<HookPatch | undefined>;

function basicHeader(clientId: string, clientSecret: string): string {
  const encoded = `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`;
  return `Basic ${Buffer.from(encoded, 'utf8').toString('base64')}`;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAdoptLegacyRefreshToken.mockResolvedValue(true);
});

describe('authorize requests: forced consent and default scope', () => {
  it('returns the consent prompt on the query and keeps every other parameter', async () => {
    const result = await runHook({
      path: '/oauth2/authorize',
      method: 'GET',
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
      method: 'GET',
      query: { client_id: 'c', prompt: 'login' },
    });

    expect(result).toEqual({
      context: {
        query: { client_id: 'c', prompt: 'consent', scope: 'openid' },
      },
    });
  });

  it('adds the prompt when the request has no query object', async () => {
    const result = await runHook({ path: '/oauth2/authorize', method: 'GET' });

    expect(result).toEqual({
      context: { query: { prompt: 'consent', scope: 'openid' } },
    });
  });

  it.each([
    ['omits scope', {}],
    ['sends an empty scope', { scope: '' }],
    ['sends a blank scope', { scope: '   ' }],
  ])('supplies the 1.6 openid default when a GET %s', async (_label, extra) => {
    const result = await runHook({
      path: '/oauth2/authorize',
      method: 'GET',
      query: { client_id: 'c', ...extra },
    });

    expect(result?.context.query?.['scope']).toBe('openid');
  });

  it('leaves a scope the client asked for alone', async () => {
    const result = await runHook({
      path: '/oauth2/authorize',
      method: 'GET',
      query: { client_id: 'c', scope: 'openid profile' },
    });

    expect(result?.context.query?.['scope']).toBe('openid profile');
  });

  it('patches the body of an external POST, which ignores the query', async () => {
    const result = await runHook({
      path: '/oauth2/authorize',
      method: 'POST',
      body: {
        client_id: 'c',
        response_type: 'code',
        redirect_uri: 'http://localhost:9876/callback',
      },
      query: { client_id: 'c' },
    });

    expect(result).toEqual({
      context: {
        body: {
          client_id: 'c',
          response_type: 'code',
          redirect_uri: 'http://localhost:9876/callback',
          prompt: 'consent',
          scope: 'openid',
        },
      },
    });
  });

  it.each([
    ['no oauth_query', {}],
    ['an empty oauth_query', { oauth_query: '' }],
    [
      'a signed oauth_query',
      { oauth_query: 'client_id=c&scope=openid&sig=s&exp=1' },
    ],
  ])(
    'still forces consent on an external POST with %s',
    async (_label, extra) => {
      // A body string is not a dispatch marker: a client can send one too.
      const result = await runHook({
        path: '/oauth2/authorize',
        method: 'POST',
        body: { client_id: 'c', ...extra },
        query: { client_id: 'c' },
      });

      expect(result?.context.body).toEqual(
        expect.objectContaining({ prompt: 'consent' }),
      );
      expect(result?.context.query).toBeUndefined();
    },
  );

  it.each([
    ['the consent endpoint resumes the flow', { accept: true }],
    ['the continue endpoint resumes the flow', { postLogin: true }],
  ])(
    'leaves the provider’s own continuation alone when %s',
    async (_label, body) => {
      // The provider re-enters its authorize endpoint through dispatchAuthEndpoint
      // with a server-owned `authorizeSettings` field; forcing the prompt again
      // would loop the user back to the consent page.
      const result = await runHook({
        path: '/oauth2/authorize',
        method: 'POST',
        authorizeSettings: {},
        body,
        query: { client_id: 'c' },
      });

      expect(result).toBeUndefined();
    },
  );

  it('does not mutate the context it was given', async () => {
    const ctx = {
      path: '/oauth2/authorize',
      method: 'GET',
      query: { client_id: 'c' },
    };

    await runHook(ctx);

    // better-auth merges only the returned patch (runBeforeHooks in
    // better-auth dist/api/dispatch.mjs), so mutation would be lost.
    expect(ctx.query).toEqual({ client_id: 'c' });
  });
});

describe('token requests: 1.6 refresh carry-over', () => {
  const REFRESH = {
    grant_type: 'refresh_token',
    refresh_token: 'legacy-rt',
  };

  it('adopts with the client from a Basic header and no body client_id', async () => {
    await runHook({
      path: '/oauth2/token',
      method: 'POST',
      headers: new Headers({
        authorization: basicHeader('local-gram-client', 'secret'),
      }),
      body: REFRESH,
    });

    expect(mockAdoptLegacyRefreshToken).toHaveBeenCalledWith({
      refreshToken: 'legacy-rt',
      clientId: 'local-gram-client',
      clientSecret: 'secret',
    });
  });

  it('adopts with body credentials when there is no Basic header', async () => {
    await runHook({
      path: '/oauth2/token',
      method: 'POST',
      headers: new Headers(),
      body: { ...REFRESH, client_id: 'c', client_secret: 'secret' },
    });

    expect(mockAdoptLegacyRefreshToken).toHaveBeenCalledWith({
      refreshToken: 'legacy-rt',
      clientId: 'c',
      clientSecret: 'secret',
    });
  });

  it('does not adopt when the body names another client than the header', async () => {
    // 1.6 refused this request; adopting first would hand the grant to the
    // header client on a request that must fail.
    await runHook({
      path: '/oauth2/token',
      method: 'POST',
      headers: new Headers({
        authorization: basicHeader('local-gram-client', 'secret'),
      }),
      body: { ...REFRESH, client_id: 'someone-else' },
    });

    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });

  it('does not adopt when the request names no client at all', async () => {
    await runHook({
      path: '/oauth2/token',
      method: 'POST',
      headers: new Headers(),
      body: REFRESH,
    });

    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });

  it('does not adopt a non-refresh grant', async () => {
    await runHook({
      path: '/oauth2/token',
      method: 'POST',
      headers: new Headers({
        authorization: basicHeader('local-gram-client', 'secret'),
      }),
      body: { grant_type: 'authorization_code', code: 'abc' },
    });

    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });
});

describe('paths that need nothing', () => {
  it.each([
    ['/oauth2/consent', { oauth_query: 'client_id=c&sig=s' }],
    ['/oauth2/register', { redirect_uris: ['http://localhost/cb'] }],
    ['/oauth2/continue', {}],
    ['/mcp/get-session', {}],
  ])('does not touch %s', async (path, body) => {
    const result = await runHook({
      path,
      method: 'POST',
      body,
      query: { client_id: 'c' },
    });

    expect(result).toBeUndefined();
    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });
});

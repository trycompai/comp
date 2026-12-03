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
) => Promise<unknown>;

beforeEach(() => {
  jest.clearAllMocks();
  mockAdoptLegacyRefreshToken.mockResolvedValue(true);
});

describe('token requests on the 1.7 path', () => {
  it('adopts a 1.6 refresh token before the provider rotates it', async () => {
    const ctx = {
      path: '/oauth2/token',
      body: {
        grant_type: 'refresh_token',
        refresh_token: 'legacy-refresh',
        client_id: 'local-gram-client',
      },
    };

    await runHook(ctx);

    expect(mockAdoptLegacyRefreshToken).toHaveBeenCalledWith({
      refreshToken: 'legacy-refresh',
      clientId: 'local-gram-client',
      clientSecret: null,
    });
  });

  it('leaves a code exchange alone', async () => {
    const ctx = {
      path: '/oauth2/token',
      body: {
        grant_type: 'authorization_code',
        code: 'code_1',
        client_id: 'local-gram-client',
      },
    };

    await runHook(ctx);

    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });

  it.each([
    [{ grant_type: 'refresh_token', client_id: 'c' }],
    [{ grant_type: 'refresh_token', refresh_token: 'rt' }],
    [{ grant_type: 'refresh_token', refresh_token: 42, client_id: 'c' }],
    [{}],
  ])('skips a refresh request without both credentials (%p)', async (body) => {
    await runHook({ path: '/oauth2/token', body });
    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });

  it('ignores a request with no body', async () => {
    await runHook({ path: '/oauth2/token' });
    expect(mockAdoptLegacyRefreshToken).not.toHaveBeenCalled();
  });

  it('propagates an adoption failure instead of letting the provider answer invalid_grant', async () => {
    mockAdoptLegacyRefreshToken.mockRejectedValue(new Error('database down'));

    await expect(
      runHook({
        path: '/oauth2/token',
        body: {
          grant_type: 'refresh_token',
          refresh_token: 'rt',
          client_id: 'c',
        },
      }),
    ).rejects.toThrow('database down');
  });
});

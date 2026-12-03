jest.mock('better-auth/crypto', () => ({
  symmetricEncrypt: ({ data }: { data: string }) =>
    Promise.resolve(`encrypted:${data}`),
  symmetricDecrypt: ({ data }: { data: string }) => Promise.resolve(data),
}));

const mockReadBearerToken = jest.fn();
const mockResolveMcpAccessToken = jest.fn();

jest.mock('./mcp-access-token', () => ({
  readBearerToken: (...args: unknown[]) => mockReadBearerToken(...args),
  resolveMcpAccessToken: (...args: unknown[]) =>
    mockResolveMcpAccessToken(...args),
}));

import type { Request, Response } from 'express';
import {
  buildProtectedResourceMetadata,
  mcpCompatEndpoints,
} from './mcp-compat-endpoints';

function fakeResponse() {
  const res = {
    status: jest.fn(),
    setHeader: jest.fn(),
    json: jest.fn(),
    end: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function fakeRequest(overrides: Record<string, unknown>): Request {
  return {
    method: 'GET',
    path: '/',
    url: '/',
    headers: {},
    ...overrides,
  } as unknown as Request;
}

/** Express 4 handlers are fire-and-forget; await the response side effect. */
async function run(
  req: Request,
  res: ReturnType<typeof fakeResponse>,
  next: jest.Mock,
): Promise<void> {
  mcpCompatEndpoints(req, res as unknown as Response, next);
  await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('buildProtectedResourceMetadata', () => {
  it('advertises BASE_URL as the resource when MCP_RESOURCE_URL is unset', () => {
    expect(
      buildProtectedResourceMetadata({
        env: { BASE_URL: 'https://api.trycomp.ai' },
      }),
    ).toEqual({
      resource: 'https://api.trycomp.ai',
      authorization_servers: ['https://api.trycomp.ai/api/auth'],
      bearer_methods_supported: ['header'],
      dpop_signing_alg_values_supported: [],
    });
  });

  it('prefers MCP_RESOURCE_URL and trims a trailing slash', () => {
    const document = buildProtectedResourceMetadata({
      env: {
        BASE_URL: 'https://api.trycomp.ai',
        MCP_RESOURCE_URL: 'https://mcp.trycomp.ai/',
      },
    });
    expect(document.resource).toBe('https://mcp.trycomp.ai');
  });
});

describe('mcpCompatEndpoints', () => {
  it('serves the 1.6 protected-resource path', async () => {
    const res = fakeResponse();
    await run(
      fakeRequest({ path: '/api/auth/.well-known/oauth-protected-resource' }),
      res,
      jest.fn(),
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ resource: expect.any(String) }),
    );
  });

  it('answers 405 on a non-GET protected-resource request', async () => {
    const res = fakeResponse();
    await run(
      fakeRequest({
        method: 'POST',
        path: '/api/auth/.well-known/oauth-protected-resource',
      }),
      res,
      jest.fn(),
    );

    expect(res.setHeader).toHaveBeenCalledWith('Allow', 'GET, HEAD');
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it('serves the 1.6 get-session body for a live token', async () => {
    mockReadBearerToken.mockReturnValue('at_1');
    mockResolveMcpAccessToken.mockResolvedValue({
      id: 'oav_1',
      userId: 'usr_1',
      clientId: 'client_1',
      scopes: ['openid', 'offline_access'],
      accessTokenExpiresAt: new Date('2026-12-03T01:00:00Z'),
      refreshTokenExpiresAt: new Date('2026-12-10T00:00:00Z'),
      legacyRefreshToken: null,
      createdAt: new Date('2026-12-03T00:00:00Z'),
      updatedAt: new Date('2026-12-03T00:00:00Z'),
    });
    const res = fakeResponse();

    await run(
      fakeRequest({ path: '/api/auth/mcp/get-session' }),
      res,
      jest.fn(),
    );

    expect(mockResolveMcpAccessToken).toHaveBeenCalledWith({ token: 'at_1' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({
      accessToken: 'at_1',
      refreshToken: null,
      accessTokenExpiresAt: '2026-12-03T01:00:00.000Z',
      refreshTokenExpiresAt: '2026-12-10T00:00:00.000Z',
      clientId: 'client_1',
      userId: 'usr_1',
      scopes: 'openid offline_access',
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
      id: 'oav_1',
    });
  });

  it('reports the row’s own last write as updatedAt (1.6 field)', async () => {
    mockReadBearerToken.mockReturnValue('at_1');
    mockResolveMcpAccessToken.mockResolvedValue({
      id: 'oat_1',
      userId: 'usr_1',
      clientId: 'client_1',
      scopes: ['openid'],
      accessTokenExpiresAt: new Date('2026-12-03T01:00:00Z'),
      refreshTokenExpiresAt: null,
      legacyRefreshToken: 'rt_plaintext',
      createdAt: new Date('2026-12-03T00:00:00Z'),
      updatedAt: new Date('2026-12-03T00:30:00Z'),
    });
    const res = fakeResponse();

    await run(
      fakeRequest({ path: '/api/auth/mcp/get-session' }),
      res,
      jest.fn(),
    );

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ updatedAt: '2026-12-03T00:30:00.000Z' }),
    );
  });

  it('reflects a 1.6 refresh token on the get-session body', async () => {
    mockReadBearerToken.mockReturnValue('at_1');
    mockResolveMcpAccessToken.mockResolvedValue({
      id: 'oat_1',
      userId: 'usr_1',
      clientId: 'client_1',
      scopes: ['openid'],
      accessTokenExpiresAt: new Date('2026-12-03T01:00:00Z'),
      refreshTokenExpiresAt: null,
      legacyRefreshToken: 'rt_plaintext',
      createdAt: new Date('2026-12-03T00:00:00Z'),
      updatedAt: new Date('2026-12-03T00:00:00Z'),
    });
    const res = fakeResponse();

    await run(
      fakeRequest({ path: '/api/auth/mcp/get-session' }),
      res,
      jest.fn(),
    );

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ refreshToken: 'rt_plaintext' }),
    );
  });

  it('answers 200 null for an unknown token, as 1.6 did', async () => {
    mockReadBearerToken.mockReturnValue('at_unknown');
    mockResolveMcpAccessToken.mockResolvedValue(null);
    const res = fakeResponse();

    await run(
      fakeRequest({ path: '/api/auth/mcp/get-session' }),
      res,
      jest.fn(),
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(null);
  });

  it('answers 200 null with a Bearer challenge when no token is sent', async () => {
    mockReadBearerToken.mockReturnValue(null);
    const res = fakeResponse();

    await run(
      fakeRequest({ path: '/api/auth/mcp/get-session' }),
      res,
      jest.fn(),
    );

    expect(res.setHeader).toHaveBeenCalledWith('WWW-Authenticate', 'Bearer');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(null);
    expect(mockResolveMcpAccessToken).not.toHaveBeenCalled();
  });

  it('answers 405 to a non-GET get-session request (1.6 was GET only)', async () => {
    mockReadBearerToken.mockReturnValue('at_1');
    const res = fakeResponse();

    await run(
      fakeRequest({ method: 'POST', path: '/api/auth/mcp/get-session' }),
      res,
      jest.fn(),
    );

    expect(res.setHeader).toHaveBeenCalledWith('Allow', 'GET');
    expect(res.status).toHaveBeenCalledWith(405);
    expect(mockResolveMcpAccessToken).not.toHaveBeenCalled();
  });

  it('passes every other path to the next handler', async () => {
    const next = jest.fn();
    await run(
      fakeRequest({ path: '/api/auth/get-session' }),
      fakeResponse(),
      next,
    );
    expect(next).toHaveBeenCalledWith();
  });
});

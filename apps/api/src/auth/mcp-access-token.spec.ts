import { createHash } from 'node:crypto';

const mockV2FindUnique = jest.fn();
const mockLegacyFindUnique = jest.fn();

jest.mock('@db', () => ({
  db: {
    oauthAccessTokenV2: {
      findUnique: (...args: unknown[]) => mockV2FindUnique(...args),
    },
    oauthAccessToken: {
      findUnique: (...args: unknown[]) => mockLegacyFindUnique(...args),
    },
  },
}));

import {
  hashMcpToken,
  readBearerToken,
  resolveMcpAccessToken,
} from './mcp-access-token';

const TOKEN = 'mcp-access-token-value';

function v2Row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'oav_1',
    userId: 'usr_1',
    clientId: 'client_1',
    scopes: ['openid', 'offline_access'],
    expiresAt: new Date(Date.now() + 60_000),
    revoked: null,
    confirmation: null,
    createdAt: new Date('2026-12-03T00:00:00Z'),
    refresh: {
      expiresAt: new Date(Date.now() + 7 * 86_400_000),
      revoked: null,
    },
    client: { disabled: false },
    ...overrides,
  };
}

function legacyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'oat_1',
    userId: 'usr_legacy',
    clientId: 'client_1',
    scopes: 'openid profile email offline_access',
    accessTokenExpiresAt: new Date(Date.now() + 60_000),
    refreshToken: 'refresh-plaintext',
    refreshTokenExpiresAt: new Date(Date.now() + 7 * 86_400_000),
    createdAt: new Date('2026-12-03T00:00:00Z'),
    updatedAt: new Date('2026-12-03T00:30:00Z'),
    application: { disabled: false },
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockV2FindUnique.mockResolvedValue(null);
  mockLegacyFindUnique.mockResolvedValue(null);
});

describe('hashMcpToken', () => {
  it('is base64url sha256 without padding, the provider token hash', () => {
    const expected = createHash('sha256').update('abc').digest('base64url');
    expect(hashMcpToken({ token: 'abc' })).toBe(expected);
    expect(hashMcpToken({ token: 'abc' })).not.toContain('=');
  });
});

describe('readBearerToken', () => {
  it.each([
    ['Bearer abc', 'abc'],
    ['bearer abc', 'abc'],
    ['  Bearer   abc  ', 'abc'],
  ])('reads %p', (header, expected) => {
    expect(
      readBearerToken({ headers: new Headers({ authorization: header }) }),
    ).toBe(expected);
  });

  it.each([null, 'Basic abc', 'Bearer', 'Bearer   '])(
    'returns null for %p',
    (header) => {
      const headers = new Headers();
      if (header !== null) headers.set('authorization', header);
      expect(readBearerToken({ headers })).toBeNull();
    },
  );
});

describe('resolveMcpAccessToken', () => {
  it('resolves a 1.7 row by the hashed token', async () => {
    mockV2FindUnique.mockResolvedValue(v2Row());

    const session = await resolveMcpAccessToken({ token: TOKEN });

    expect(mockV2FindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { token: hashMcpToken({ token: TOKEN }) },
      }),
    );
    expect(mockLegacyFindUnique).not.toHaveBeenCalled();
    expect(session).toMatchObject({
      id: 'oav_1',
      userId: 'usr_1',
      clientId: 'client_1',
      scopes: ['openid', 'offline_access'],
      legacyRefreshToken: null,
    });
    // The 1.7 table has no updatedAt column; the row's last write is its insert.
    expect(session?.updatedAt).toEqual(new Date('2026-12-03T00:00:00Z'));
  });

  it('falls back to the 1.6 row when the 1.7 table has none', async () => {
    mockLegacyFindUnique.mockResolvedValue(legacyRow());

    const session = await resolveMcpAccessToken({ token: TOKEN });

    expect(mockLegacyFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { accessToken: TOKEN } }),
    );
    expect(session).toMatchObject({
      userId: 'usr_legacy',
      scopes: ['openid', 'profile', 'email', 'offline_access'],
      legacyRefreshToken: 'refresh-plaintext',
      updatedAt: new Date('2026-12-03T00:30:00Z'),
    });
  });

  it.each([
    ['the row is expired', { expiresAt: new Date(Date.now() - 1000) }],
    ['the row was revoked', { revoked: new Date() }],
    ['it belongs to a disabled client', { client: { disabled: true } }],
    ['it is a client-credentials token', { userId: null }],
    ['it is DPoP bound', { confirmation: { jkt: 'thumbprint' } }],
  ])('returns null when %s', async (_label, overrides) => {
    mockV2FindUnique.mockResolvedValue(v2Row(overrides));

    await expect(resolveMcpAccessToken({ token: TOKEN })).resolves.toBeNull();
    // A 1.7 row that exists is terminal: the 1.6 row must not resurrect it.
    expect(mockLegacyFindUnique).not.toHaveBeenCalled();
  });

  it('drops the refresh expiry once the refresh token is revoked', async () => {
    mockV2FindUnique.mockResolvedValue(
      v2Row({
        refresh: {
          expiresAt: new Date(Date.now() + 86_400_000),
          revoked: new Date(),
        },
      }),
    );

    const session = await resolveMcpAccessToken({ token: TOKEN });
    expect(session?.refreshTokenExpiresAt).toBeNull();
  });

  it.each([
    ['it is expired', { accessTokenExpiresAt: new Date(Date.now() - 1000) }],
    ['its client is disabled', { application: { disabled: true } }],
    ['it has no user', { userId: null }],
  ])('returns null for a 1.6 row when %s', async (_label, overrides) => {
    mockLegacyFindUnique.mockResolvedValue(legacyRow(overrides));
    await expect(resolveMcpAccessToken({ token: TOKEN })).resolves.toBeNull();
  });

  it('returns null for an unknown token', async () => {
    await expect(resolveMcpAccessToken({ token: TOKEN })).resolves.toBeNull();
  });

  it('returns null for an empty token without touching the database', async () => {
    await expect(resolveMcpAccessToken({ token: '' })).resolves.toBeNull();
    expect(mockV2FindUnique).not.toHaveBeenCalled();
    expect(mockLegacyFindUnique).not.toHaveBeenCalled();
  });
});

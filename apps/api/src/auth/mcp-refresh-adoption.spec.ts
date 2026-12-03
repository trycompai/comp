const mockRefreshFindUnique = jest.fn();
const mockRefreshCreate = jest.fn();
const mockLegacyFindUnique = jest.fn();
const mockLegacyDelete = jest.fn();
const mockClientFindUnique = jest.fn();
const mockTransaction = jest.fn();

jest.mock('@db', () => ({
  db: {
    oauthRefreshToken: {
      findUnique: (...a: unknown[]) => mockRefreshFindUnique(...a),
      create: (...a: unknown[]) => mockRefreshCreate(...a),
    },
    oauthAccessToken: {
      findUnique: (...a: unknown[]) => mockLegacyFindUnique(...a),
      delete: (...a: unknown[]) => mockLegacyDelete(...a),
    },
    oauthClient: {
      findUnique: (...a: unknown[]) => mockClientFindUnique(...a),
    },
    $transaction: (...a: unknown[]) => mockTransaction(...a),
  },
}));

import { adoptLegacyRefreshToken } from './mcp-refresh-adoption';
import { hashMcpToken } from './mcp-access-token';

const REFRESH_TOKEN = 'legacy-refresh-token';
const CLIENT_ID = 'local-gram-client';

function legacyRow(overrides: Record<string, unknown> = {}) {
  return {
    clientId: CLIENT_ID,
    userId: 'usr_1',
    scopes: 'openid profile email offline_access',
    refreshTokenExpiresAt: new Date(Date.now() + 7 * 86_400_000),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRefreshFindUnique.mockResolvedValue(null);
  mockRefreshCreate.mockResolvedValue({});
  mockLegacyDelete.mockResolvedValue({});
  mockLegacyFindUnique.mockResolvedValue(legacyRow());
  mockClientFindUnique.mockResolvedValue({ disabled: false });
  mockTransaction.mockImplementation((operations: Promise<unknown>[]) =>
    Promise.all(operations),
  );
});

describe('adoptLegacyRefreshToken', () => {
  it('writes the hashed 1.7 row and deletes the 1.6 row in one transaction', async () => {
    await expect(
      adoptLegacyRefreshToken({
        refreshToken: REFRESH_TOKEN,
        clientId: CLIENT_ID,
      }),
    ).resolves.toBe(true);

    expect(mockRefreshCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        token: hashMcpToken({ token: REFRESH_TOKEN }),
        clientId: CLIENT_ID,
        userId: 'usr_1',
        scopes: ['openid', 'profile', 'email', 'offline_access'],
      }),
    });
    expect(mockLegacyDelete).toHaveBeenCalledWith({
      where: { refreshToken: REFRESH_TOKEN },
    });
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the token was already adopted', async () => {
    mockRefreshFindUnique.mockResolvedValue({ id: 'ort_1' });

    await expect(
      adoptLegacyRefreshToken({
        refreshToken: REFRESH_TOKEN,
        clientId: CLIENT_ID,
      }),
    ).resolves.toBe(false);
    expect(mockRefreshCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['the 1.6 row is gone', () => mockLegacyFindUnique.mockResolvedValue(null)],
    [
      'the token belongs to another client',
      () =>
        mockLegacyFindUnique.mockResolvedValue(
          legacyRow({ clientId: 'other' }),
        ),
    ],
    [
      'the token has expired',
      () =>
        mockLegacyFindUnique.mockResolvedValue(
          legacyRow({ refreshTokenExpiresAt: new Date(Date.now() - 1000) }),
        ),
    ],
    [
      'the 1.6 row has no user',
      () => mockLegacyFindUnique.mockResolvedValue(legacyRow({ userId: null })),
    ],
    [
      'the client was not copied',
      () => mockClientFindUnique.mockResolvedValue(null),
    ],
    [
      'the client is disabled',
      () => mockClientFindUnique.mockResolvedValue({ disabled: true }),
    ],
  ])('does nothing when %s', async (_label, arrange) => {
    arrange();

    await expect(
      adoptLegacyRefreshToken({
        refreshToken: REFRESH_TOKEN,
        clientId: CLIENT_ID,
      }),
    ).resolves.toBe(false);
    expect(mockRefreshCreate).not.toHaveBeenCalled();
  });

  it.each(['P2002', 'P2025'])(
    'treats a %s race with a concurrent adoption as done',
    async (code) => {
      const error = Object.assign(new Error('prisma'), { code });
      mockTransaction.mockRejectedValue(error);

      await expect(
        adoptLegacyRefreshToken({
          refreshToken: REFRESH_TOKEN,
          clientId: CLIENT_ID,
        }),
      ).resolves.toBe(true);
    },
  );

  it('rethrows an unexpected database error', async () => {
    mockTransaction.mockRejectedValue(new Error('connection lost'));

    await expect(
      adoptLegacyRefreshToken({
        refreshToken: REFRESH_TOKEN,
        clientId: CLIENT_ID,
      }),
    ).rejects.toThrow('connection lost');
  });

  it('returns false for empty inputs without touching the database', async () => {
    await expect(
      adoptLegacyRefreshToken({ refreshToken: '', clientId: CLIENT_ID }),
    ).resolves.toBe(false);
    await expect(
      adoptLegacyRefreshToken({ refreshToken: REFRESH_TOKEN, clientId: '' }),
    ).resolves.toBe(false);
    expect(mockRefreshFindUnique).not.toHaveBeenCalled();
  });
});

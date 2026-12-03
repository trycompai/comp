const mockRefreshFindUnique = jest.fn();
const mockRefreshCreate = jest.fn();
const mockLegacyFindUnique = jest.fn();
const mockLegacyDelete = jest.fn();
const mockClientFindUnique = jest.fn();
const mockApplicationFindUnique = jest.fn();
const mockConsentFindFirst = jest.fn();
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
    oauthApplication: {
      findUnique: (...a: unknown[]) => mockApplicationFindUnique(...a),
    },
    oauthConsent: {
      findFirst: (...a: unknown[]) => mockConsentFindFirst(...a),
    },
    $transaction: (...a: unknown[]) => mockTransaction(...a),
  },
}));

import { adoptLegacyRefreshToken } from './mcp-refresh-adoption';
import { hashMcpToken } from './mcp-access-token';

const REFRESH_TOKEN = 'legacy-refresh-token';
const CLIENT_ID = 'local-gram-client';
const CLIENT_SECRET = 'legacy-client-secret';
const USER_ID = 'usr_1';

function legacyRow(overrides: Record<string, unknown> = {}) {
  return {
    clientId: CLIENT_ID,
    userId: USER_ID,
    scopes: 'openid profile email offline_access',
    refreshTokenExpiresAt: new Date(Date.now() + 7 * 86_400_000),
    ...overrides,
  };
}

function adopt(overrides: Record<string, unknown> = {}) {
  return adoptLegacyRefreshToken({
    refreshToken: REFRESH_TOKEN,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    ...overrides,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRefreshFindUnique.mockResolvedValue(null);
  mockRefreshCreate.mockResolvedValue({});
  mockLegacyDelete.mockResolvedValue({});
  mockLegacyFindUnique.mockResolvedValue(legacyRow());
  mockClientFindUnique.mockResolvedValue({ disabled: false });
  mockApplicationFindUnique.mockResolvedValue({
    type: 'web',
    clientSecret: CLIENT_SECRET,
  });
  mockConsentFindFirst.mockResolvedValue({ id: 'oac_1' });
  mockTransaction.mockImplementation((operations: Promise<unknown>[]) =>
    Promise.all(operations),
  );
});

describe('adoptLegacyRefreshToken', () => {
  it('writes the hashed 1.7 row and deletes the 1.6 row in one transaction', async () => {
    await expect(adopt()).resolves.toBe(true);

    expect(mockRefreshCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        token: hashMcpToken({ token: REFRESH_TOKEN }),
        clientId: CLIENT_ID,
        userId: USER_ID,
        scopes: ['openid', 'profile', 'email', 'offline_access'],
      }),
    });
    expect(mockLegacyDelete).toHaveBeenCalledWith({
      where: { refreshToken: REFRESH_TOKEN },
    });
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it('requires the approved 1.6 consent of that client and user', async () => {
    await adopt();

    expect(mockConsentFindFirst).toHaveBeenCalledWith({
      where: { clientId: CLIENT_ID, userId: USER_ID, consentGiven: true },
      select: { id: true },
    });
  });

  it('does nothing when the token was already adopted (replay)', async () => {
    mockRefreshFindUnique.mockResolvedValue({ id: 'ort_1' });

    await expect(adopt()).resolves.toBe(false);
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
      'the 1.6 grant never asked for offline access',
      () =>
        mockLegacyFindUnique.mockResolvedValue(
          legacyRow({ scopes: 'openid profile email' }),
        ),
    ],
    [
      'the 1.6 row has no scopes at all',
      () => mockLegacyFindUnique.mockResolvedValue(legacyRow({ scopes: '' })),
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

    await expect(adopt()).resolves.toBe(false);
    expect(mockRefreshCreate).not.toHaveBeenCalled();
    expect(mockLegacyDelete).not.toHaveBeenCalled();
  });

  it('does nothing when no 1.6 consent row covers the grant', async () => {
    mockConsentFindFirst.mockResolvedValue(null);

    await expect(adopt()).resolves.toBe(false);
    expect(mockRefreshCreate).not.toHaveBeenCalled();
    expect(mockLegacyDelete).not.toHaveBeenCalled();
  });

  it('does nothing when the consent was withdrawn', async () => {
    // Prisma matches only consentGiven=true, so a withdrawn row is no result.
    mockConsentFindFirst.mockImplementation(
      ({ where }: { where: { consentGiven?: boolean } }) =>
        Promise.resolve(
          where.consentGiven === true ? null : { id: 'oac_withdrawn' },
        ),
    );

    await expect(adopt()).resolves.toBe(false);
    expect(mockRefreshCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['no secret is presented for a confidential client', null],
    ['the presented secret is wrong', 'not-the-secret'],
    [
      'the presented secret is a prefix of the stored one',
      CLIENT_SECRET.slice(0, -1),
    ],
  ])('does nothing and writes nothing when %s', async (_label, presented) => {
    await expect(adopt({ clientSecret: presented })).resolves.toBe(false);
    expect(mockRefreshCreate).not.toHaveBeenCalled();
    expect(mockLegacyDelete).not.toHaveBeenCalled();
  });

  it('does nothing when the 1.6 client row is missing', async () => {
    mockApplicationFindUnique.mockResolvedValue(null);

    await expect(adopt()).resolves.toBe(false);
    expect(mockRefreshCreate).not.toHaveBeenCalled();
  });

  it('does not require a secret from a 1.6 public client', async () => {
    mockApplicationFindUnique.mockResolvedValue({
      type: 'public',
      clientSecret: '',
    });

    await expect(adopt({ clientSecret: null })).resolves.toBe(true);
    expect(mockRefreshCreate).toHaveBeenCalledTimes(1);
  });

  it('authenticates the client before it moves the grant', async () => {
    await adopt({ clientSecret: 'wrong' });

    // Both tables are untouched, so the old pods can still use the grant.
    expect(mockRefreshCreate).not.toHaveBeenCalled();
    expect(mockLegacyDelete).not.toHaveBeenCalled();
  });

  it.each(['P2002', 'P2025'])(
    'treats a %s race with a concurrent adoption as done',
    async (code) => {
      const error = Object.assign(new Error('prisma'), { code });
      mockTransaction.mockRejectedValue(error);

      await expect(adopt()).resolves.toBe(true);
    },
  );

  it('rethrows an unexpected database error', async () => {
    mockTransaction.mockRejectedValue(new Error('connection lost'));

    await expect(adopt()).rejects.toThrow('connection lost');
  });

  it('returns false for empty inputs without touching the database', async () => {
    await expect(
      adoptLegacyRefreshToken({
        refreshToken: '',
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
      }),
    ).resolves.toBe(false);
    await expect(
      adoptLegacyRefreshToken({
        refreshToken: REFRESH_TOKEN,
        clientId: '',
        clientSecret: CLIENT_SECRET,
      }),
    ).resolves.toBe(false);
    expect(mockRefreshFindUnique).not.toHaveBeenCalled();
  });
});

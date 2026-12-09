const mockUserFindUnique = jest.fn();
const mockTransaction = jest.fn();
const deleteMocks = {
  oauthAccessTokenV2: jest.fn(),
  oauthRefreshToken: jest.fn(),
  oauthConsentV2: jest.fn(),
  oauthAccessToken: jest.fn(),
  oauthConsent: jest.fn(),
};

jest.mock('@db', () => ({
  db: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
    oauthAccessTokenV2: {
      deleteMany: (...args: unknown[]) =>
        deleteMocks.oauthAccessTokenV2(...args),
    },
    oauthRefreshToken: {
      deleteMany: (...args: unknown[]) =>
        deleteMocks.oauthRefreshToken(...args),
    },
    oauthConsentV2: {
      deleteMany: (...args: unknown[]) => deleteMocks.oauthConsentV2(...args),
    },
    oauthAccessToken: {
      deleteMany: (...args: unknown[]) => deleteMocks.oauthAccessToken(...args),
    },
    oauthConsent: {
      deleteMany: (...args: unknown[]) => deleteMocks.oauthConsent(...args),
    },
  },
}));

import {
  isUserBanned,
  revokeMcpOAuthAfterBan,
} from './mcp-oauth-ban-revocation';

describe('isUserBanned', () => {
  const now = new Date('2026-12-08T12:00:00Z');

  it.each([
    { banned: null, banExpires: null, expected: false },
    { banned: false, banExpires: null, expected: false },
    { banned: true, banExpires: null, expected: true },
    {
      banned: true,
      banExpires: new Date('2026-12-09T00:00:00Z'),
      expected: true,
    },
    {
      banned: true,
      banExpires: new Date('2026-12-07T00:00:00Z'),
      expected: false,
    },
  ])('%j', ({ banned, banExpires, expected }) => {
    expect(isUserBanned({ banned, banExpires, now })).toBe(expected);
  });
});

describe('revokeMcpOAuthAfterBan', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const mock of Object.values(deleteMocks)) {
      mock.mockImplementation((args: unknown) => args);
    }
    mockTransaction.mockResolvedValue([]);
  });

  it('deletes every MCP OAuth token and consent of the banned user', async () => {
    mockUserFindUnique.mockResolvedValue({ banned: true, banExpires: null });

    await revokeMcpOAuthAfterBan({
      path: '/admin/ban-user',
      body: { userId: 'usr_banned' },
    });

    for (const mock of Object.values(deleteMocks)) {
      expect(mock).toHaveBeenCalledWith({ where: { userId: 'usr_banned' } });
    }
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it('keeps tokens when the ban did not take effect', async () => {
    mockUserFindUnique.mockResolvedValue({ banned: false, banExpires: null });

    await revokeMcpOAuthAfterBan({
      path: '/admin/ban-user',
      body: { userId: 'usr_1' },
    });

    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('ignores other admin routes', async () => {
    await revokeMcpOAuthAfterBan({
      path: '/admin/unban-user',
      body: { userId: 'usr_1' },
    });

    expect(mockUserFindUnique).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('ignores a ban request without a user id', async () => {
    await revokeMcpOAuthAfterBan({ path: '/admin/ban-user', body: {} });

    expect(mockUserFindUnique).not.toHaveBeenCalled();
  });
});

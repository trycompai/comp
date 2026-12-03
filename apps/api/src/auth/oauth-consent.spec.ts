const mockVerifyOAuthQueryParams = jest.fn();
const mockOauthClientFindUnique = jest.fn();
const mockVerificationFindFirst = jest.fn();
const mockApplicationFindUnique = jest.fn();

jest.mock('@better-auth/oauth-provider', () => ({
  verifyOAuthQueryParams: (...args: unknown[]) =>
    mockVerifyOAuthQueryParams(...args),
}));

jest.mock('@db', () => ({
  db: {
    oauthClient: {
      findUnique: (...args: unknown[]) => mockOauthClientFindUnique(...args),
    },
    verification: {
      findFirst: (...args: unknown[]) => mockVerificationFindFirst(...args),
    },
    oauthApplication: {
      findUnique: (...args: unknown[]) => mockApplicationFindUnique(...args),
    },
  },
}));

jest.mock('./hybrid-auth.guard', () => ({ HybridAuthGuard: class {} }));
jest.mock('./permission.guard', () => ({
  PermissionGuard: class {},
  PERMISSIONS_KEY: 'permissions',
}));
jest.mock('./app-access', () => ({ resolveRolePermissions: jest.fn() }));

import { NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthController } from './auth.controller';
import { getPendingConsent, OAuthConsentQueryDto } from './oauth-consent';
import { SessionOnlyGuard } from './session-only.guard';
import { SKIP_ORG_CHECK_KEY } from './skip-org-check.decorator';

const SECRET = 'test-secret';
process.env.SECRET_KEY = SECRET;
const QUERY =
  'client_id=local-gram-client&redirect_uri=http%3A%2F%2Flocalhost%3A9876%2Fcallback&scope=openid+offline_access&exp=9999999999&sig=abc';

beforeEach(() => {
  jest.clearAllMocks();
  mockVerifyOAuthQueryParams.mockResolvedValue(true);
  mockOauthClientFindUnique.mockResolvedValue({
    name: 'Comp AI MCP (Gram)',
    disabled: false,
    scopes: ['openid', 'profile', 'email', 'offline_access'],
  });
});

describe('getPendingConsent with a signed authorization query', () => {
  it('returns the client, destination and requested scopes', async () => {
    await expect(
      getPendingConsent({ oauthQuery: QUERY, userId: 'usr_1', secret: SECRET }),
    ).resolves.toEqual({
      clientName: 'Comp AI MCP (Gram)',
      redirectUri: 'http://localhost:9876/callback',
      scopes: ['openid', 'offline_access'],
    });

    expect(mockVerifyOAuthQueryParams).toHaveBeenCalledWith(QUERY, SECRET);
    expect(mockOauthClientFindUnique).toHaveBeenCalledWith({
      where: { clientId: 'local-gram-client' },
      select: { name: true, disabled: true, scopes: true },
    });
  });

  it('falls back to the client scopes when the request named none', async () => {
    const withoutScope =
      'client_id=local-gram-client&redirect_uri=http%3A%2F%2Flocalhost%3A9876%2Fcallback&exp=1&sig=abc';

    const consent = await getPendingConsent({
      oauthQuery: withoutScope,
      userId: 'usr_1',
      secret: SECRET,
    });

    expect(consent.scopes).toEqual([
      'openid',
      'profile',
      'email',
      'offline_access',
    ]);
  });

  it.each([
    [
      'the signature or expiry is invalid',
      () => mockVerifyOAuthQueryParams.mockResolvedValue(false),
    ],
    [
      'the client is unknown',
      () => mockOauthClientFindUnique.mockResolvedValue(null),
    ],
    [
      'the client is disabled',
      () =>
        mockOauthClientFindUnique.mockResolvedValue({
          name: 'Comp AI MCP (Gram)',
          disabled: true,
          scopes: [],
        }),
    ],
  ])('responds with a generic not found when %s', async (_label, arrange) => {
    arrange();
    await expect(
      getPendingConsent({ oauthQuery: QUERY, userId: 'usr_1', secret: SECRET }),
    ).rejects.toThrow(new NotFoundException());
  });

  it.each([
    [
      'client_id',
      'redirect_uri=http%3A%2F%2Flocalhost%3A9876%2Fcallback&exp=1&sig=a',
    ],
    ['redirect_uri', 'client_id=local-gram-client&exp=1&sig=a'],
  ])('responds with not found when %s is missing', async (_label, query) => {
    await expect(
      getPendingConsent({ oauthQuery: query, userId: 'usr_1', secret: SECRET }),
    ).rejects.toThrow(new NotFoundException());
  });

  it('responds with not found when the API has no secret to verify with', async () => {
    await expect(
      getPendingConsent({ oauthQuery: QUERY, userId: 'usr_1', secret: '' }),
    ).rejects.toThrow(new NotFoundException());
    expect(mockVerifyOAuthQueryParams).not.toHaveBeenCalled();
  });

  it('responds with not found when no query and no consent code are given', async () => {
    await expect(
      getPendingConsent({ userId: 'usr_1', secret: SECRET }),
    ).rejects.toThrow(new NotFoundException());
  });
});

describe('getPendingConsent with the 1.6 consent code', () => {
  const CODE = 'AbCdEf0123456789AbCdEf0123456789';

  it('still resolves a 1.6 verification record', async () => {
    mockVerificationFindFirst.mockResolvedValue({
      value: JSON.stringify({
        clientId: 'local-gram-client',
        redirectURI: 'http://localhost:9876/callback',
        userId: 'usr_1',
        requireConsent: true,
      }),
      expiresAt: new Date(Date.now() + 60_000),
    });
    mockApplicationFindUnique.mockResolvedValue({
      name: 'Comp AI MCP (Gram)',
      disabled: false,
    });

    await expect(
      getPendingConsent({ consentCode: CODE, userId: 'usr_1' }),
    ).resolves.toEqual({
      clientName: 'Comp AI MCP (Gram)',
      redirectUri: 'http://localhost:9876/callback',
      scopes: [],
    });
  });

  it('responds with not found when no 1.7 authorization created the code', async () => {
    mockVerificationFindFirst.mockResolvedValue(null);

    await expect(
      getPendingConsent({ consentCode: CODE, userId: 'usr_1' }),
    ).rejects.toThrow(new NotFoundException());
  });
});

describe('OAuthConsentQueryDto', () => {
  it('accepts a signed oauth_query', async () => {
    const dto = plainToInstance(OAuthConsentQueryDto, { oauth_query: QUERY });
    expect(await validate(dto)).toHaveLength(0);
  });

  it.each([
    [{ oauth_query: 42 }],
    [{ oauth_query: ['a', 'b'] }],
    [{ consent_code: 'short' }],
    [{ consent_code: `${'a'.repeat(16)}&x=1` }],
  ])('rejects %p', async (query) => {
    const dto = plainToInstance(OAuthConsentQueryDto, query);
    expect((await validate(dto)).length).toBeGreaterThan(0);
  });
});

describe('AuthController.getOAuthConsent', () => {
  const handler: object = Object.getOwnPropertyDescriptor(
    AuthController.prototype,
    'getOAuthConsent',
  )?.value;

  it('only accepts browser sessions and does not need an active organization', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      SessionOnlyGuard,
    ]);
    expect(Reflect.getMetadata(SKIP_ORG_CHECK_KEY, handler)).toBe(true);
  });

  it('passes the signed query through for the signed-in user', async () => {
    await expect(
      new AuthController().getOAuthConsent('usr_1', { oauth_query: QUERY }),
    ).resolves.toMatchObject({
      clientName: 'Comp AI MCP (Gram)',
      scopes: ['openid', 'offline_access'],
    });
  });
});

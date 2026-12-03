// The adopter's default store is Prisma-backed; the specs inject a fake, and
// importing the real client would open a connection.
jest.mock('@db', () => ({ db: {} }));

// better-auth is ESM-only and jest here runs CommonJS, so the provider
// factories are stubbed by a stock-shaped fake: each returns a `getUserInfo`
// that decodes the id token and applies `mapProfileToUser`, mirroring
// `@better-auth/core`'s google/github/microsoft providers — but, like the real
// stock instance built without `getUserInfo`, it never calls back into the
// override.
jest.mock('better-auth/social-providers', () => {
  const decodeIdToken = (idToken?: string) => {
    if (!idToken) return null;
    const [, payload] = idToken.split('.');
    try {
      return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
  };

  const stockProvider = (id: string) => (options: Record<string, unknown>) => ({
    id,
    name: id,
    options,
    getUserInfo: async (token: { idToken?: string }) => {
      const claims = decodeIdToken(token.idToken);
      if (!claims) return null;
      const { mapProfileToUser } = options;
      const mapped =
        typeof mapProfileToUser === 'function'
          ? await mapProfileToUser(claims)
          : {};
      return {
        // 1.7 leaves `id` out of `user`: the account key comes from the
        // profile's `accountSubject` claim.
        user: {
          email: claims.email,
          emailVerified: claims.email_verified,
          ...mapped,
        },
        data: claims,
      };
    },
  });

  return {
    google: stockProvider('google'),
    github: stockProvider('github'),
    microsoft: stockProvider('microsoft'),
  };
});

import {
  accountSubjectIds,
  hardenGithubProviderOptions,
  hardenGoogleProviderOptions,
  withProvenEmail,
} from './provider-sign-in-policy';
import {
  fakeIdToken,
  stockResult,
  type StockUserInfo,
} from './provider-sign-in-policy.spec-helpers';

function buildPolicy({
  result,
  linkedEmail = null,
  providerId = 'google',
}: {
  result: StockUserInfo | null;
  linkedEmail?: string | null;
  providerId?: 'google' | 'github' | 'microsoft';
}) {
  const findLinkedAccount = jest.fn(() =>
    Promise.resolve(linkedEmail === null ? null : { email: linkedEmail }),
  );
  const stockGetUserInfo = jest.fn(() => Promise.resolve(result));
  const getUserInfo = withProvenEmail({
    providerId,
    stockGetUserInfo,
    findLinkedAccount,
  });
  return { getUserInfo, stockGetUserInfo, findLinkedAccount };
}

describe('withProvenEmail', () => {
  it('returns null when the provider could not describe the user', async () => {
    const { getUserInfo, findLinkedAccount } = buildPolicy({ result: null });

    await expect(getUserInfo({})).resolves.toBeNull();
    expect(findLinkedAccount).not.toHaveBeenCalled();
  });

  it('refuses an unverified provider email', async () => {
    const { getUserInfo, findLinkedAccount } = buildPolicy({
      result: stockResult({ email: 'owner@trycomp.ai', emailVerified: false }),
      linkedEmail: 'owner@trycomp.ai',
    });

    await expect(getUserInfo({})).resolves.toBeNull();
    expect(findLinkedAccount).not.toHaveBeenCalled();
  });

  it('passes a verified, not-yet-linked identity straight through', async () => {
    const result = stockResult({
      email: 'owner@trycomp.ai',
      emailVerified: true,
      id: 'provider-user-1',
    });
    const { getUserInfo, findLinkedAccount } = buildPolicy({ result });

    await expect(getUserInfo({})).resolves.toBe(result);
    expect(findLinkedAccount).toHaveBeenCalledWith({
      providerId: 'google',
      providerAccountId: 'provider-user-1',
    });
  });

  it('passes when the linked account has the same email in another case', async () => {
    const result = stockResult({
      email: 'Owner@TryComp.ai',
      emailVerified: true,
      id: 'provider-user-1',
    });
    const { getUserInfo } = buildPolicy({
      result,
      linkedEmail: 'owner@trycomp.ai',
    });

    await expect(getUserInfo({})).resolves.toBe(result);
  });

  it('refuses when the linked account belongs to a different email', async () => {
    const { getUserInfo } = buildPolicy({
      result: stockResult({
        email: 'attacker@example.com',
        emailVerified: true,
        id: 'provider-user-1',
      }),
      linkedEmail: 'owner@trycomp.ai',
    });

    await expect(getUserInfo({})).resolves.toBeNull();
  });

  it('refuses a linked account when the provider sent no email', async () => {
    const { getUserInfo } = buildPolicy({
      result: stockResult({
        email: null,
        emailVerified: true,
        id: 'provider-user-1',
      }),
      linkedEmail: 'owner@trycomp.ai',
    });

    await expect(getUserInfo({})).resolves.toBeNull();
  });

  it('finds the linked row by the profile claim when user.id is absent', async () => {
    // The 1.7 contract: `user` carries no id, `data` carries the claims.
    const { getUserInfo, findLinkedAccount } = buildPolicy({
      result: stockResult({
        email: 'attacker@example.com',
        emailVerified: true,
        data: { sub: 'google-user-1' },
      }),
      linkedEmail: 'owner@trycomp.ai',
    });

    await expect(getUserInfo({})).resolves.toBeNull();
    expect(findLinkedAccount).toHaveBeenCalledWith({
      providerId: 'google',
      providerAccountId: 'google-user-1',
    });
  });

  it('refuses an identity the provider named no account for', async () => {
    const { getUserInfo, findLinkedAccount } = buildPolicy({
      result: stockResult({ email: 'owner@trycomp.ai', emailVerified: true }),
    });

    await expect(getUserInfo({})).resolves.toBeNull();
    expect(findLinkedAccount).not.toHaveBeenCalled();
  });
});

describe('accountSubjectIds', () => {
  it('reads GitHub numeric ids and Google strings', () => {
    expect(
      accountSubjectIds({
        providerId: 'github',
        userInfo: { user: {}, data: { id: 4711 } },
      }),
    ).toEqual(['4711']);
    expect(
      accountSubjectIds({
        providerId: 'google',
        userInfo: { user: {}, data: { sub: 'google-user-1' } },
      }),
    ).toEqual(['google-user-1']);
  });
});

describe('provider wiring', () => {
  it('installs the policy on Google while delegating to stock behaviour', async () => {
    const findLinkedAccount = jest.fn(() => Promise.resolve(null));
    const options = hardenGoogleProviderOptions({
      options: { clientId: 'client-id', clientSecret: 'client-secret' },
      findLinkedAccount,
    });

    expect(options.clientId).toBe('client-id');
    expect(options.clientSecret).toBe('client-secret');

    const userInfo = await options.getUserInfo?.({
      idToken: fakeIdToken({
        sub: 'google-user-1',
        email: 'owner@trycomp.ai',
        email_verified: true,
      }),
    });

    expect(userInfo?.user).toMatchObject({
      email: 'owner@trycomp.ai',
      emailVerified: true,
    });
    expect(findLinkedAccount).toHaveBeenCalledWith({
      providerId: 'google',
      providerAccountId: 'google-user-1',
    });
  });

  it('refuses an unverified Google identity through the stock path', async () => {
    const options = hardenGoogleProviderOptions({
      options: { clientId: 'client-id', clientSecret: 'client-secret' },
      findLinkedAccount: () => Promise.resolve(null),
    });

    await expect(
      options.getUserInfo?.({
        idToken: fakeIdToken({
          sub: 'google-user-1',
          email: 'owner@trycomp.ai',
          email_verified: false,
        }),
      }),
    ).resolves.toBeNull();
  });

  it('keeps GitHub client credentials', () => {
    const options = hardenGithubProviderOptions({
      options: { clientId: 'client-id', clientSecret: 'client-secret' },
      findLinkedAccount: () => Promise.resolve(null),
    });

    expect(options.clientId).toBe('client-id');
    expect(typeof options.getUserInfo).toBe('function');
  });
});

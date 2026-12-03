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
  hardenMicrosoftProviderOptions,
  withProvenEmail,
} from './provider-sign-in-policy';
import type { AdoptMicrosoftAccountId } from './provider-sign-in-policy';
import { mapMicrosoftProfileToUser } from './microsoft-email';
import {
  MicrosoftAccountIdConflictError,
  type MicrosoftAdoptionOutcome,
} from './microsoft-account-id';

interface StockUserInfo {
  user: {
    id?: string;
    email?: string | null;
    emailVerified: boolean;
  };
  data: unknown;
}

function stockResult({
  email,
  emailVerified,
  id,
  data = { raw: true },
}: {
  email: string | null;
  emailVerified: boolean;
  id?: string;
  data?: unknown;
}): StockUserInfo {
  return { user: { id, email, emailVerified }, data };
}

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

function fakeIdToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.signature`;
}

function buildMicrosoft(options: {
  adopt: AdoptMicrosoftAccountId;
  linkedEmail?: string | null;
}) {
  return hardenMicrosoftProviderOptions({
    options: {
      clientId: 'client-id',
      clientSecret: 'client-secret',
      tenantId: 'common',
      prompt: 'select_account',
      mapProfileToUser: mapMicrosoftProfileToUser,
    },
    findLinkedAccount: jest.fn(() =>
      Promise.resolve(
        options.linkedEmail === undefined || options.linkedEmail === null
          ? null
          : { email: options.linkedEmail },
      ),
    ),
    adoptAccountId: options.adopt,
  });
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
      result: stockResult({ email: null, emailVerified: true, id: 'provider-user-1' }),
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

  it('checks every Microsoft key a row can live under', async () => {
    // 1.7 keys on `oid`, 1.6 keyed on `sub`: during the roll both can exist.
    // A row under the 1.6 key with another email must still refuse the sign-in,
    // even though the `oid` row the callback will use proves the email.
    const findLinkedAccount = jest.fn(
      (params: { providerAccountId: string }) =>
        Promise.resolve(
          params.providerAccountId === 'microsoft-oid'
            ? { email: 'owner@trycomp.ai' }
            : { email: 'other@trycomp.ai' },
        ),
    );
    const getUserInfo = withProvenEmail({
      providerId: 'microsoft',
      stockGetUserInfo: () =>
        Promise.resolve(
          stockResult({
            email: 'owner@trycomp.ai',
            emailVerified: true,
            data: { sub: 'microsoft-sub', oid: 'microsoft-oid' },
          }),
        ),
      findLinkedAccount,
    });

    await expect(getUserInfo({})).resolves.toBeNull();
    expect(findLinkedAccount.mock.calls).toEqual([
      [{ providerId: 'microsoft', providerAccountId: 'microsoft-oid' }],
      [{ providerId: 'microsoft', providerAccountId: 'microsoft-sub' }],
    ]);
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

  it('keeps a 1.6-style user.id as the last key', () => {
    expect(
      accountSubjectIds({
        providerId: 'microsoft',
        userInfo: { user: { id: 'sub-in-user' }, data: { sub: 'sub-in-data' } },
      }),
    ).toEqual(['sub-in-data', 'sub-in-user']);
  });
});

describe('provider wiring', () => {
  const adopt: AdoptMicrosoftAccountId = jest.fn(
    (): Promise<MicrosoftAdoptionOutcome> => Promise.resolve('created'),
  );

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

  it('keeps Microsoft mapProfileToUser on the stock instance', async () => {
    const options = buildMicrosoft({ adopt });

    expect(options.mapProfileToUser).toBe(mapMicrosoftProfileToUser);
    expect(options.tenantId).toBe('common');

    // The stock instance must apply mapProfileToUser: Entra work accounts only
    // carry `preferred_username`, and that is what the verified check reads.
    const userInfo = await options.getUserInfo?.({
      idToken: fakeIdToken({
        sub: 'microsoft-user-1',
        oid: 'microsoft-oid',
        preferred_username: 'owner@trycomp.ai',
        verified_primary_email: ['owner@trycomp.ai'],
      }),
    });

    expect(userInfo?.user).toMatchObject({
      email: 'owner@trycomp.ai',
      emailVerified: true,
    });
  });

  it('adopts the oid alias with the raw profile before the account lookup', async () => {
    const adoptAccountId = jest.fn(
      (): Promise<MicrosoftAdoptionOutcome> => Promise.resolve('created'),
    );
    const options = buildMicrosoft({ adopt: adoptAccountId });

    await options.getUserInfo?.({
      idToken: fakeIdToken({
        sub: 'microsoft-sub',
        oid: 'microsoft-oid',
        preferred_username: 'owner@trycomp.ai',
        verified_primary_email: ['owner@trycomp.ai'],
      }),
    });

    expect(adoptAccountId).toHaveBeenCalledWith({
      profile: expect.objectContaining({
        sub: 'microsoft-sub',
        oid: 'microsoft-oid',
      }),
    });
  });

  it('does not adopt for a sign-in the email proof refused', async () => {
    const adoptAccountId = jest.fn(
      (): Promise<MicrosoftAdoptionOutcome> => Promise.resolve('created'),
    );
    const options = buildMicrosoft({
      adopt: adoptAccountId,
      linkedEmail: 'owner@trycomp.ai',
    });

    await expect(
      options.getUserInfo?.({
        idToken: fakeIdToken({
          sub: 'microsoft-sub',
          oid: 'microsoft-oid',
          preferred_username: 'attacker@example.com',
          verified_primary_email: ['attacker@example.com'],
        }),
      }),
    ).resolves.toBeNull();
    expect(adoptAccountId).not.toHaveBeenCalled();
  });

  it('fails the sign-in when the oid row belongs to somebody else', async () => {
    const conflict = new MicrosoftAccountIdConflictError({
      accountId: 'microsoft-oid',
    });
    const options = buildMicrosoft({
      adopt: () => Promise.reject(conflict),
    });

    await expect(
      options.getUserInfo?.({
        idToken: fakeIdToken({
          sub: 'microsoft-sub',
          oid: 'microsoft-oid',
          preferred_username: 'owner@trycomp.ai',
          verified_primary_email: ['owner@trycomp.ai'],
        }),
      }),
    ).rejects.toBe(conflict);
  });
});

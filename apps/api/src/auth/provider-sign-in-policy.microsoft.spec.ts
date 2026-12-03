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
  hardenMicrosoftProviderOptions,
  withProvenEmail,
} from './provider-sign-in-policy';
import type { AdoptMicrosoftAccountId } from './provider-sign-in-policy';
import { mapMicrosoftProfileToUser } from './microsoft-email';
import {
  MicrosoftAccountIdConflictError,
  type MicrosoftAdoptionOutcome,
} from './microsoft-account-id';
import {
  fakeIdToken,
  stockResult,
} from './provider-sign-in-policy.spec-helpers';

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

describe('withProvenEmail — Microsoft keys', () => {
  it('checks every Microsoft key a row can live under', async () => {
    // 1.7 keys on `oid`, 1.6 keyed on `sub`: during the roll both can exist.
    // A row under the 1.6 key with another email must still refuse the sign-in,
    // even though the `oid` row the callback will use proves the email.
    const findLinkedAccount = jest.fn((params: { providerAccountId: string }) =>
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

describe('accountSubjectIds — Microsoft', () => {
  it('keeps a 1.6-style user.id as the last key', () => {
    expect(
      accountSubjectIds({
        providerId: 'microsoft',
        userInfo: { user: { id: 'sub-in-user' }, data: { sub: 'sub-in-data' } },
      }),
    ).toEqual(['sub-in-data', 'sub-in-user']);
  });
});

describe('Microsoft provider wiring', () => {
  const adopt: AdoptMicrosoftAccountId = jest.fn(
    (): Promise<MicrosoftAdoptionOutcome> => Promise.resolve('created'),
  );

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
    const adoptAccountId = jest.fn((): Promise<MicrosoftAdoptionOutcome> =>
      Promise.resolve('created'),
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
    const adoptAccountId = jest.fn((): Promise<MicrosoftAdoptionOutcome> =>
      Promise.resolve('created'),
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

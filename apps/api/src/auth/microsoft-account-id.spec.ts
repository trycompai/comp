// The adopter's default store is Prisma-backed; the specs inject a fake, and
// importing the real client would open a connection. The transaction body runs
// against the fake below so the lock order can be asserted.
const mockTransaction = jest.fn();
jest.mock('@db', () => ({
  db: { $transaction: (...args: unknown[]) => mockTransaction(...args) },
}));

import {
  MICROSOFT_ACCOUNT_COPY_SELECT,
  MICROSOFT_OID_ALIAS_LOCK,
  MicrosoftAccountIdConflictError,
  adoptMicrosoftAccountId,
} from './microsoft-account-id';
import type {
  MicrosoftAccountAliasInput,
  MicrosoftAccountCopySource,
  MicrosoftAccountStore,
} from './microsoft-account-id';

interface Row extends MicrosoftAccountCopySource {
  providerId: string;
  accountId: string;
}

function copySource(): MicrosoftAccountCopySource {
  return {
    userId: 'usr_1',
    accessToken: 'at-1.6',
    refreshToken: 'rt-1.6',
    idToken: 'header.payload.signature',
    scope: 'openid profile email',
    accessTokenExpiresAt: new Date('2026-01-02T00:00:00.000Z'),
    refreshTokenExpiresAt: new Date('2026-02-01T00:00:00.000Z'),
  };
}

/** The Account row 1.6 wrote: keyed on the Entra `sub`. */
function legacyRow(overrides: Partial<Row> = {}): Row {
  return {
    providerId: 'microsoft',
    accountId: 'sub-of-the-user',
    ...copySource(),
    ...overrides,
  };
}

function fakeStore(rows: Row[]) {
  const locks: { providerId: string; accountId: string }[] = [];
  const created: MicrosoftAccountAliasInput[] = [];
  const store: MicrosoftAccountStore = {
    withAccountRowLocked: async ({ providerId, accountId, run }) => {
      locks.push({ providerId, accountId });
      return run({
        findAccount: async (where) =>
          rows.find(
            (row) =>
              row.providerId === where.providerId &&
              row.accountId === where.accountId,
          ) ?? null,
        createAccount: async (data) => {
          created.push(data);
          rows.push({ ...data });
          return data;
        },
      });
    },
  };
  return { store, rows, locks, created };
}

const PROFILE = { sub: 'sub-of-the-user', oid: 'oid-of-the-user' };

describe('adoptMicrosoftAccountId', () => {
  it('creates the oid alias beside the 1.6 sub row and leaves it untouched', async () => {
    const { store, rows, created } = fakeStore([legacyRow()]);

    await expect(
      adoptMicrosoftAccountId({ providerId: 'microsoft', profile: PROFILE, store }),
    ).resolves.toBe('created');

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      providerId: 'microsoft',
      accountId: 'oid-of-the-user',
      userId: 'usr_1',
      accessToken: 'at-1.6',
      refreshToken: 'rt-1.6',
      idToken: 'header.payload.signature',
      scope: 'openid profile email',
      accessTokenExpiresAt: new Date('2026-01-02T00:00:00.000Z'),
      refreshTokenExpiresAt: new Date('2026-02-01T00:00:00.000Z'),
      // The login is the provider's; a password would be a second way in.
      password: null,
    });
    expect(created[0]?.createdAt).toBeInstanceOf(Date);
    expect(created[0]?.createdAt.getTime()).toBe(created[0]?.updatedAt.getTime());

    const sub = rows.find((row) => row.accountId === 'sub-of-the-user');
    expect(sub).toEqual(legacyRow());
  });

  it('locks the 1.6 sub row, which is what serialises a concurrent adoption', async () => {
    const { store, locks } = fakeStore([legacyRow()]);

    await adoptMicrosoftAccountId({ providerId: 'microsoft', profile: PROFILE, store });

    expect(locks).toEqual([
      { providerId: 'microsoft', accountId: 'sub-of-the-user' },
    ]);
  });

  it('is a no-op when the alias is already there for the same user', async () => {
    const { store, created } = fakeStore([
      legacyRow(),
      legacyRow({ accountId: 'oid-of-the-user' }),
    ]);

    await expect(
      adoptMicrosoftAccountId({ providerId: 'microsoft', profile: PROFILE, store }),
    ).resolves.toBe('present');
    expect(created).toHaveLength(0);
  });

  it('answers present when only the oid row exists (the post-roll state)', async () => {
    const { store, created } = fakeStore([
      legacyRow({ accountId: 'oid-of-the-user' }),
    ]);

    await expect(
      adoptMicrosoftAccountId({ providerId: 'microsoft', profile: PROFILE, store }),
    ).resolves.toBe('present');
    expect(created).toHaveLength(0);
  });

  it('refuses when the oid row belongs to a different user', async () => {
    const { store, created } = fakeStore([
      legacyRow(),
      legacyRow({ accountId: 'oid-of-the-user', userId: 'usr_somebody_else' }),
    ]);

    await expect(
      adoptMicrosoftAccountId({ providerId: 'microsoft', profile: PROFILE, store }),
    ).rejects.toBeInstanceOf(MicrosoftAccountIdConflictError);
    expect(created).toHaveLength(0);
  });

  it('does nothing for a first-time sign-in with no 1.6 row', async () => {
    const { store, created } = fakeStore([]);

    await expect(
      adoptMicrosoftAccountId({ providerId: 'microsoft', profile: PROFILE, store }),
    ).resolves.toBe('none');
    expect(created).toHaveLength(0);
  });

  it('does nothing without an oid, without a sub, or when they are equal', async () => {
    const { store, locks } = fakeStore([legacyRow()]);

    await expect(
      adoptMicrosoftAccountId({
        providerId: 'microsoft',
        profile: { sub: 'sub-of-the-user' },
        store,
      }),
    ).resolves.toBe('none');
    await expect(
      adoptMicrosoftAccountId({
        providerId: 'microsoft',
        profile: { oid: 'oid-of-the-user' },
        store,
      }),
    ).resolves.toBe('none');
    await expect(
      adoptMicrosoftAccountId({
        providerId: 'microsoft',
        profile: { oid: 'same', sub: 'same' },
        store,
      }),
    ).resolves.toBe('none');
    // No lock taken, so a malformed profile cannot hold a transaction open.
    expect(locks).toEqual([]);
  });

  it('ignores non-string claims and a profile that is not an object', async () => {
    const { store, locks } = fakeStore([legacyRow()]);

    await expect(
      adoptMicrosoftAccountId({
        providerId: 'microsoft',
        profile: { sub: 42, oid: 'oid-of-the-user' },
        store,
      }),
    ).resolves.toBe('none');
    await expect(
      adoptMicrosoftAccountId({
        providerId: 'microsoft',
        profile: 'not-a-profile',
        store,
      }),
    ).resolves.toBe('none');
    expect(locks).toEqual([]);
  });
});

describe('prismaMicrosoftAccountStore', () => {
  beforeEach(() => {
    mockTransaction.mockReset();
  });

  it('takes the shared oid lock before it looks for the alias', async () => {
    const order: string[] = [];
    const tx = {
      $queryRawUnsafe: async (query: string) => {
        order.push(query === MICROSOFT_OID_ALIAS_LOCK ? 'oid-lock' : 'other');
        return [];
      },
      $queryRaw: async () => {
        order.push('sub-row-lock');
        return [];
      },
      account: {
        findFirst: async () => {
          order.push('find');
          return null;
        },
        create: async () => {
          order.push('create');
          return {};
        },
      },
    };
    mockTransaction.mockImplementation(
      async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    );

    // No sub row and no oid row: the adopter's two reads and nothing else.
    await adoptMicrosoftAccountId({ providerId: 'microsoft', profile: PROFILE });

    expect(order).toContain('oid-lock');
    expect(order.indexOf('oid-lock')).toBeLessThan(order.indexOf('find'));
    expect(order.indexOf('sub-row-lock')).toBeLessThan(order.indexOf('find'));
  });
});

describe('MICROSOFT_ACCOUNT_COPY_SELECT', () => {
  it('selects exactly the columns an alias copies', () => {
    expect(Object.keys(MICROSOFT_ACCOUNT_COPY_SELECT).sort()).toEqual([
      'accessToken',
      'accessTokenExpiresAt',
      'idToken',
      'refreshToken',
      'refreshTokenExpiresAt',
      'scope',
      'userId',
    ]);
  });
});

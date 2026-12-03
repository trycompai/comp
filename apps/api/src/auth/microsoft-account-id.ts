import { Logger } from '@nestjs/common';
import { db } from '@db';

const logger = new Logger('MicrosoftAccountId');

/**
 * Gives a Microsoft Account row its 1.7 key as an ALIAS, on demand.
 *
 * WHAT CHANGED
 * ------------
 * 1.6 keyed a Microsoft login on the Entra `sub` (the stock provider returned
 * `user.id = sub`) and every row this application stored holds that value in
 * `Account.accountId`. 1.7 keys it on the `oid` claim
 * (`accountSubject: ({ profile }) => profile.oid` in
 * `@better-auth/core/dist/social-providers/microsoft-entra-id.mjs:32`), which is
 * stable per user per tenant where `sub` is per user per PAIR of tenant and
 * application. A 1.7 lookup by `oid` alone therefore misses every row 1.6 wrote.
 *
 * WHY AN ALIAS AND NOT A REWRITE
 * ------------------------------
 * The cutover is a ROLLING deploy: while a 1.7 pod adds the `oid` key, a 1.6 pod
 * can still serve the next sign-in, and 1.6 resolves the user by `sub`. Rewriting
 * the row would move it out from under that pod and answer `account_not_linked`
 * — a lockout for a user whose row was fine. So this module only ever CREATES a
 * second row and leaves the 1.6 one alone.
 *
 * WHERE THE ADOPTION RUNS, AND WHY THAT IS SAFE
 * ---------------------------------------------
 * The wrapper in ./provider-sign-in-policy.ts runs inside the provider's own
 * `getUserInfo`. 1.7's callback calls it at
 * `better-auth/dist/api/routes/callback.mjs:120`, before it derives the account
 * key (`:137`) and long before it looks the Account up (`:172`,
 * `handleOAuthUserInfo`). The profile it hands over is the id token carried by
 * the response to the code exchange with Microsoft's configured HTTPS token
 * endpoint
 * (`@better-auth/core/dist/oauth2/validate-authorization-code.mjs:50-70`,
 * `social-providers/microsoft-entra-id.mjs:60-68,97-103`) — that is the normal
 * redirect callback path, and it does not verify the token against JWKS. The
 * JWKS verifier (`oauth2/verify-id-token.mjs:38-55`) is used for
 * client-submitted direct id-token sign-in, not here. Either way the claims
 * come from a response this server authenticated over TLS, never from the
 * browser.
 *
 * CONCURRENCY WITHOUT A UNIQUE INDEX
 * ----------------------------------
 * `Account` has no unique index on (providerId, accountId), so two writers could
 * both read "no `oid` row" and both insert one — two rows behind one key, which
 * 1.7 then refuses to resolve. A bare `INSERT ... WHERE NOT EXISTS` does not
 * close that: under READ COMMITTED the `NOT EXISTS` check takes no lock on the
 * row that does not exist yet, so both statements pass it.
 *
 * There are two writers: this adopter, and the migration
 * (packages/db/prisma/migrations/20261203000100_microsoft_account_oid_alias),
 * whose snapshot can overlap the deploy that first runs this code. Both take
 * the same transaction-scoped advisory lock before they check for the `oid` row
 * (`pg_advisory_xact_lock`, a fixed key — see `MICROSOFT_OID_ALIAS_LOCK`), so
 * the second writer's check always sees the first writer's row. The fixed key
 * also serialises two `sub` rows that carry the same `oid`, which a row lock on
 * one of them would not.
 *
 * The row lock on the 1.6 `sub` row (`SELECT ... FOR UPDATE`, see
 * `withAccountRowLocked` below) stays: it serialises two adoptions of the same
 * sign-in on their own row, and locks nothing when that row is absent.
 *
 * WHEN THE `oid` ROW IS SOMEBODY ELSE'S
 * -------------------------------------
 * The `sub` row this module reads is the sign-in's own 1.6 row, so its `userId`
 * is the account the person in front of us authenticated as. If the `oid` row
 * already belongs to a DIFFERENT user, 1.7's own `oid` lookup would resolve this
 * sign-in to that other person — the adoption is the last point that can tell the
 * two apart, so it REFUSES rather than answering "already present". Two users
 * traded for one Entra object stays a merge decision for a human, never a silent
 * sign-in as the wrong one.
 */

/** The columns an alias copies off the row it aliases, plus the owner. */
export interface MicrosoftAccountCopySource {
  userId: string;
  accessToken: string | null;
  refreshToken: string | null;
  idToken: string | null;
  scope: string | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
}

/** The `select` both lookups use: everything a create has to carry over. */
export const MICROSOFT_ACCOUNT_COPY_SELECT = {
  userId: true,
  accessToken: true,
  refreshToken: true,
  idToken: true,
  scope: true,
  accessTokenExpiresAt: true,
  refreshTokenExpiresAt: true,
} as const;

/** The row a create writes: the source columns plus the 1.7 key and timestamps. */
export interface MicrosoftAccountAliasInput extends MicrosoftAccountCopySource {
  providerId: string;
  accountId: string;
  // The 1.6 row had no password, and neither does its alias: the login is the
  // provider's, so a password here would be a second way in.
  password: null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MicrosoftAccountAccountWhere {
  providerId: string;
  accountId: string;
}

export interface MicrosoftAccountTransaction {
  findAccount: (
    where: MicrosoftAccountAccountWhere,
  ) => Promise<MicrosoftAccountCopySource | null>;
  createAccount: (data: MicrosoftAccountAliasInput) => Promise<unknown>;
}

export interface MicrosoftAccountStore {
  /**
   * Runs `run` inside one transaction, holding the shared oid alias lock and a
   * row lock on the `(providerId, accountId)` row of the 1.6 key. See the
   * concurrency note in the module comment.
   */
  withAccountRowLocked: <T>(params: {
    providerId: string;
    accountId: string;
    run: (tx: MicrosoftAccountTransaction) => Promise<T>;
  }) => Promise<T>;
}

/**
 * The transaction-scoped advisory lock every writer of the `oid` identity takes
 * before it checks for the alias: this adopter and the oid alias migration. The
 * key is fixed on purpose — the point is that they take turns — and the
 * migration repeats the same expression verbatim.
 */
export const MICROSOFT_OID_ALIAS_LOCK =
  `SELECT pg_advisory_xact_lock(hashtext('comp:microsoft-oid-alias'))`;

/**
 * The Prisma-backed store. `SELECT ... FOR UPDATE` is the row lock; the
 * advisory lock above is what serialises this adopter against the migration.
 * A row that is absent locks nothing, which is correct here: with no `sub` row
 * there is nothing to copy and no insert can race.
 */
export function prismaMicrosoftAccountStore(database: {
  $transaction: typeof db.$transaction;
}): MicrosoftAccountStore {
  return {
    withAccountRowLocked: ({ providerId, accountId, run }) =>
      database.$transaction(async (tx) => {
        // Before the existence check, so a migration inserting the same `oid`
        // at this moment either finished before the check or waits for us.
        await tx.$queryRawUnsafe(MICROSOFT_OID_ALIAS_LOCK);
        await tx.$queryRaw`
          SELECT "id" FROM "Account"
          WHERE "providerId" = ${providerId} AND "accountId" = ${accountId}
          FOR UPDATE`;
        return run({
          findAccount: (where) =>
            tx.account.findFirst({
              where,
              select: MICROSOFT_ACCOUNT_COPY_SELECT,
            }),
          createAccount: (data) => tx.account.create({ data }),
        });
      }),
  };
}

/**
 * What a sign-in did to the table:
 * - `created` — the alias was added beside the 1.6 row;
 * - `present` — an `oid` row already existed (this call, or another sign-in's);
 * - `none` — nothing to alias and nothing to do.
 */
export type MicrosoftAdoptionOutcome = 'created' | 'present' | 'none';

/** Stable code for a refusal, so callers and logs can name the situation. */
export const MICROSOFT_ACCOUNT_ID_CONFLICT_CODE =
  'MICROSOFT_ACCOUNT_ID_CONFLICT';

/**
 * The sign-in holds a `sub` row for one user and its `oid` already belongs to
 * another. Thrown INSTEAD of adopting, which fails the sign-in: a non-APIError
 * throw out of `getUserInfo` is re-raised by better-auth's dispatcher rather
 * than answered, so no session is created and nothing is written.
 *
 * A plain Error on purpose: better-auth is ESM-only and this module is imported
 * by jest, which cannot load it.
 */
export class MicrosoftAccountIdConflictError extends Error {
  readonly code = MICROSOFT_ACCOUNT_ID_CONFLICT_CODE;
  /** The `oid` key whose row belongs to somebody else. An id, no tokens. */
  readonly accountId: string;

  constructor({ accountId }: { accountId: string }) {
    super(
      `refusing sign-in: the microsoft account row keyed on this oid belongs to a different user (${accountId})`,
    );
    this.name = 'MicrosoftAccountIdConflictError';
    this.accountId = accountId;
  }
}

/**
 * Refuse a cross-user `oid` row: log the ids that make it a conflict (never a
 * token or an email) and hand back the error to throw.
 */
function refuseCrossUserAlias({
  oid,
  aliasUserId,
  legacyUserId,
}: {
  oid: string;
  aliasUserId: string;
  legacyUserId: string;
}): MicrosoftAccountIdConflictError {
  logger.warn(
    `refusing adoption: oid row belongs to a different user ` +
      `(oid=${oid} sub-row-user=${legacyUserId} oid-row-user=${aliasUserId})`,
  );
  return new MicrosoftAccountIdConflictError({ accountId: oid });
}

const defaultStore = prismaMicrosoftAccountStore(db);

function claimString(source: unknown, key: 'oid' | 'sub'): string | null {
  if (typeof source !== 'object' || source === null) return null;
  const value = Reflect.get(source, key);
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Add the `(microsoft, oid)` alias for this sign-in's `(microsoft, sub)` row.
 * The row it copies is never modified or deleted.
 */
export async function adoptMicrosoftAccountId({
  providerId,
  profile,
  store = defaultStore,
}: {
  providerId: string;
  profile: unknown;
  store?: MicrosoftAccountStore;
}): Promise<MicrosoftAdoptionOutcome> {
  const oid = claimString(profile, 'oid');
  const sub = claimString(profile, 'sub');
  // No oid means this token cannot be keyed the 1.7 way; no sub means there is
  // no 1.6 row to alias. Nothing to do either way.
  if (oid === null || sub === null || oid === sub) return 'none';

  return store.withAccountRowLocked({
    providerId,
    accountId: sub,
    run: async (tx) => {
      const legacy = await tx.findAccount({ providerId, accountId: sub });
      const alias = await tx.findAccount({ providerId, accountId: oid });

      if (alias !== null) {
        // The one case this module must not wave through: the `oid` row is
        // another person's, and 1.7 would look this sign-in up by it.
        if (legacy !== null && legacy.userId !== alias.userId) {
          throw refuseCrossUserAlias({
            oid,
            aliasUserId: alias.userId,
            legacyUserId: legacy.userId,
          });
        }
        // Same user, or no 1.6 row to disagree with.
        return 'present';
      }

      // Nothing on the 1.6 key: a first-time sign-in. Upstream creates what it
      // needs.
      if (legacy === null) return 'none';

      const now = new Date();
      await tx.createAccount({
        userId: legacy.userId,
        providerId,
        accountId: oid,
        accessToken: legacy.accessToken,
        refreshToken: legacy.refreshToken,
        idToken: legacy.idToken,
        scope: legacy.scope,
        accessTokenExpiresAt: legacy.accessTokenExpiresAt,
        refreshTokenExpiresAt: legacy.refreshTokenExpiresAt,
        password: null,
        createdAt: now,
        updatedAt: now,
      });
      return 'created';
    },
  });
}

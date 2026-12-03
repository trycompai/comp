import { SQL } from 'bun';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { join } from 'node:path';

/**
 * Runs the Microsoft `oid` alias migration against its own scratch schema in
 * the database `DATABASE_URL` names — the migrated one in CI — with the rows
 * the migration has to classify: a normal 1.6 row, a row without an id token,
 * an undecodable token, an already-aliased row, an `oid` owned by another user,
 * and a token whose `sub` names a different account. It also runs the file
 * twice, because a migration that cannot be re-run is a migration that cannot
 * be retried.
 *
 * The schema here is the `Account` table as the init migration creates it: the
 * fixture only needs the columns the migration reads and writes.
 */

const MIGRATION_PATH = join(
  import.meta.dir,
  '../prisma/migrations/20261203000100_microsoft_account_oid_alias/migration.sql',
);

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL must point at a Postgres database');

const STORED_AT = '2026-01-01 00:00:00';

const SCHEMA_STATEMENTS = [
  `CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA public`,
  `CREATE OR REPLACE FUNCTION generate_prefixed_cuid(prefix text)
   RETURNS text AS $$
   BEGIN
     RETURN prefix || '_' || LOWER(TO_HEX(EXTRACT(EPOCH FROM NOW())::BIGINT))
       || encode(gen_random_bytes(8), 'hex');
   END;
   $$ LANGUAGE plpgsql`,
  `CREATE TABLE "User" (
     "id" TEXT NOT NULL,
     "name" TEXT NOT NULL,
     "email" TEXT NOT NULL,
     "emailVerified" BOOLEAN NOT NULL DEFAULT false,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     CONSTRAINT "User_pkey" PRIMARY KEY ("id")
   )`,
  `CREATE TABLE "Account" (
     "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('acc'::text),
     "accountId" TEXT NOT NULL,
     "providerId" TEXT NOT NULL,
     "userId" TEXT NOT NULL,
     "accessToken" TEXT,
     "refreshToken" TEXT,
     "idToken" TEXT,
     "accessTokenExpiresAt" TIMESTAMP(3),
     "refreshTokenExpiresAt" TIMESTAMP(3),
     "scope" TEXT,
     "password" TEXT,
     "createdAt" TIMESTAMP(3) NOT NULL,
     "updatedAt" TIMESTAMP(3) NOT NULL,
     CONSTRAINT "Account_pkey" PRIMARY KEY ("id"),
     CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId")
       REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
   )`,
];

interface SeededAccount {
  accountId: string;
  providerId: string;
  userId: string;
  idToken: string | null;
  accessToken?: string;
  refreshToken?: string;
  scope?: string;
}

interface AccountRow {
  accountId: string;
  providerId: string;
  userId: string;
  accessToken: string | null;
  refreshToken: string | null;
  idToken: string | null;
  scope: string | null;
  password: string | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
}

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.signature`;
}

/** What a 1.6 sign-in left behind. */
const SEED: SeededAccount[] = [
  {
    // A: the normal row — the token names this row's `sub` and carries an `oid`.
    accountId: 'sub-alice',
    providerId: 'microsoft',
    userId: 'usr_alice',
    idToken: idToken({ sub: 'sub-alice', oid: 'oid-alice', tid: 'tenant-1' }),
    accessToken: 'alice-access-token',
    refreshToken: 'alice-refresh-token',
    scope: 'openid profile email',
  },
  {
    // B: no id token — nothing to read, skipped.
    accountId: 'sub-bob',
    providerId: 'microsoft',
    userId: 'usr_bob',
    idToken: null,
  },
  {
    // C: an undecodable token — skipped, and the migration does not abort.
    accountId: 'sub-carol',
    providerId: 'microsoft',
    userId: 'usr_carol',
    idToken: 'not-a-jwt-at-all',
  },
  {
    // D: already aliased. The `oid` row exists for the same user.
    accountId: 'sub-dan',
    providerId: 'microsoft',
    userId: 'usr_dan',
    idToken: idToken({ sub: 'sub-dan', oid: 'oid-dan' }),
  },
  {
    accountId: 'oid-dan',
    providerId: 'microsoft',
    userId: 'usr_dan',
    idToken: null,
  },
  {
    // E: the `oid` already belongs to a DIFFERENT user. Never merge, never
    // duplicate.
    accountId: 'sub-erin',
    providerId: 'microsoft',
    userId: 'usr_erin',
    idToken: idToken({ sub: 'sub-erin', oid: 'oid-frank' }),
  },
  {
    accountId: 'oid-frank',
    providerId: 'microsoft',
    userId: 'usr_frank',
    idToken: null,
  },
  {
    // F: the token's `sub` names a different account — not this row's token.
    accountId: 'sub-gina',
    providerId: 'microsoft',
    userId: 'usr_gina',
    idToken: idToken({ sub: 'sub-somebody-else', oid: 'oid-gina' }),
  },
  {
    // G: another provider's row is out of scope even with both claims.
    accountId: 'google-sub-hank',
    providerId: 'google',
    userId: 'usr_hank',
    idToken: idToken({ sub: 'google-sub-hank', oid: 'oid-hank' }),
  },
];

describe('20261203000100_microsoft_account_oid_alias', () => {
  const schema = `microsoft_alias_test_${Date.now()}_${Math.floor(
    Math.random() * 1e6,
  )}`;
  // `.file()` runs the migration's own BEGIN/COMMIT, which Bun only allows on a
  // single-connection client — the same connection that carries the scratch
  // schema's `search_path`.
  const sql = new SQL({ url: databaseUrl, max: 1 });

  async function accounts(): Promise<AccountRow[]> {
    return (await sql.unsafe(
      `SELECT "accountId", "providerId", "userId", "accessToken",
              "refreshToken", "idToken", "scope", "password",
              "accessTokenExpiresAt", "refreshTokenExpiresAt"
       FROM "${schema}"."Account" ORDER BY "accountId"`,
    )) as AccountRow[];
  }

  beforeAll(async () => {
    await sql.unsafe(`CREATE SCHEMA "${schema}"`);
    await sql.unsafe(`SET search_path TO "${schema}", public`);
    for (const statement of SCHEMA_STATEMENTS) {
      await sql.unsafe(statement);
    }
    for (const row of SEED) {
      await sql.unsafe(
        `INSERT INTO "User" ("id", "name", "email")
         VALUES ($1, $1, $1 || '@acme.test') ON CONFLICT DO NOTHING`,
        [row.userId],
      );
    }
    for (const row of SEED) {
      await sql.unsafe(
        `INSERT INTO "Account" (
           "accountId", "providerId", "userId", "accessToken", "refreshToken",
           "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt", "scope",
           "createdAt", "updatedAt"
         ) VALUES ($1, $2, $3, $4, $5, $6,
           $7::timestamp, $8::timestamp, $9, $10::timestamp, $10::timestamp)`,
        [
          row.accountId,
          row.providerId,
          row.userId,
          row.accessToken ?? null,
          row.refreshToken ?? null,
          row.idToken,
          row.accessToken ? '2026-02-01 00:00:00' : null,
          row.refreshToken ? '2026-03-01 00:00:00' : null,
          row.scope ?? null,
          STORED_AT,
        ],
      );
    }
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await sql.close();
  });

  it('adds the oid alias for the row it can decode, and nothing else', async () => {
    const before = await accounts();

    await sql.file(MIGRATION_PATH);

    const after = await accounts();
    const added = after.filter(
      (row) => !before.some((old) => old.accountId === row.accountId),
    );

    // Exactly one alias: Alice's. Bob, Carol, Dan, Erin and Gina add nothing,
    // and the google row is out of scope.
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      accountId: 'oid-alice',
      providerId: 'microsoft',
      userId: 'usr_alice',
      accessToken: 'alice-access-token',
      refreshToken: 'alice-refresh-token',
      scope: 'openid profile email',
      password: null,
    });
    expect(added[0]?.idToken).toBe(SEED[0]?.idToken);
    expect(added[0]?.accessTokenExpiresAt).not.toBeNull();
    expect(added[0]?.refreshTokenExpiresAt).not.toBeNull();

    // The rows it copied from are untouched.
    const untouched = after.filter((row) =>
      before.some((old) => old.accountId === row.accountId),
    );
    expect(untouched).toEqual(before);
  });

  it('is idempotent: a second run inserts nothing', async () => {
    const before = await accounts();

    await sql.file(MIGRATION_PATH);

    expect(await accounts()).toEqual(before);
  });
});

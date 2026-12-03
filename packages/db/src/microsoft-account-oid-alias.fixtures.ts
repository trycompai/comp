import { join } from 'node:path';

/**
 * Shared fixtures for the Microsoft `oid` alias migration test: the migration's
 * path, the `Account` table as the init migration creates it, and the 1.6 rows
 * the migration has to classify.
 */

export const MIGRATION_PATH = join(
  import.meta.dir,
  '../prisma/migrations/20261203000100_microsoft_account_oid_alias/migration.sql',
);

export const STORED_AT = '2026-01-01 00:00:00';

export const SCHEMA_STATEMENTS = [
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

export interface SeededAccount {
  accountId: string;
  providerId: string;
  userId: string;
  idToken: string | null;
  accessToken?: string;
  refreshToken?: string;
  scope?: string;
}

export interface AccountRow {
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

export function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.signature`;
}

/** What a 1.6 sign-in left behind. */
export const SEED: SeededAccount[] = [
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

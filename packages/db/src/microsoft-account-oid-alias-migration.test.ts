import { SQL } from 'bun';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  MIGRATION_PATH,
  SCHEMA_STATEMENTS,
  SEED,
  STORED_AT,
  idToken,
  type AccountRow,
} from './microsoft-account-oid-alias.fixtures';

/**
 * Runs the Microsoft `oid` alias migration against its own scratch schema in
 * the database `DATABASE_URL` names — the migrated one in CI — with the rows
 * the migration has to classify: a normal 1.6 row, a row without an id token,
 * an undecodable token, an already-aliased row, an `oid` owned by another user,
 * and a token whose `sub` names a different account. It also runs the file
 * twice, because a migration that cannot be re-run is a migration that cannot
 * be retried, and once beside a live runtime adoption, because the two writers
 * share one advisory lock.
 *
 * The schema here is the `Account` table as the init migration creates it: the
 * fixture only needs the columns the migration reads and writes.
 */

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL must point at a Postgres database');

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

  it('serialises the migration against a runtime adoption at the same moment', async () => {
    // The adopter's steps, in SQL: take the shared lock, check for the `oid`
    // row, then insert it. The migration runs in another connection while that
    // transaction is open, so it can only proceed once it commits — the
    // interleaving the migration's snapshot NOT EXISTS alone does not cover
    // (apps/api/src/auth/microsoft-account-id.ts).
    await sql.unsafe(
      `INSERT INTO "Account" ("accountId", "providerId", "userId", "idToken",
         "createdAt", "updatedAt")
       VALUES ('sub-race', 'microsoft', 'usr_alice', $1, $2::timestamp, $2::timestamp)`,
      [idToken({ sub: 'sub-race', oid: 'oid-race' }), STORED_AT],
    );

    const client = new SQL({ url: databaseUrl, max: 2 });
    const runtime = await client.reserve();
    const migrator = await client.reserve();
    try {
      await runtime.unsafe(`SET search_path TO "${schema}", public`);
      await migrator.unsafe(`SET search_path TO "${schema}", public`);

      // The adopter's steps: the shared lock, its existence check, its insert.
      await runtime.unsafe('BEGIN');
      await runtime.unsafe(
        `SELECT pg_advisory_xact_lock(hashtext('comp:microsoft-oid-alias'))`,
      );
      const found = (await runtime.unsafe(
        `SELECT 1 FROM "Account"
         WHERE "providerId" = 'microsoft' AND "accountId" = 'oid-race'`,
      )) as unknown[];
      expect(found).toHaveLength(0);

      const migration = (async () => {
        for (const statement of splitStatements(await Bun.file(MIGRATION_PATH).text())) {
          await migrator.unsafe(statement);
        }
      })();
      await waitUntilMigrationBlocks(runtime);

      await runtime.unsafe(
        `INSERT INTO "Account" ("accountId", "providerId", "userId", "idToken",
           "createdAt", "updatedAt")
         SELECT 'oid-race', 'microsoft', 'usr_alice', $1,
           $2::timestamp, $2::timestamp
         WHERE NOT EXISTS (
           SELECT 1 FROM "Account"
           WHERE "providerId" = 'microsoft' AND "accountId" = 'oid-race')`,
        [idToken({ sub: 'sub-race', oid: 'oid-race' }), STORED_AT],
      );
      await runtime.unsafe('COMMIT');
      await migration;

      expect(
        await sql.unsafe(
          `SELECT "userId" FROM "${schema}"."Account" WHERE "accountId" = 'oid-race'`,
        ),
      ).toEqual([{ userId: 'usr_alice' }]);
    } finally {
      await Promise.allSettled([runtime.release(), migrator.release()]);
      await client.close();
    }
  });
});

/**
 * Splits the migration into its statements so a test can run them one at a
 * time: Bun's SQL client defers a multi-statement send until every other
 * client's transaction has ended, which would hide the block this test is
 * about. Handles the dollar-quoted function body and `--` comments.
 */
function splitStatements(text: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    if (text.startsWith('$$', index)) {
      quoted = !quoted;
      current += '$$';
      index += 1;
      continue;
    }
    if (!quoted && text.startsWith('--', index)) {
      while (index < text.length && text[index] !== '\n') index += 1;
      current += '\n';
      continue;
    }
    if (!quoted && text[index] === ';') {
      statements.push(current.trim());
      current = '';
      continue;
    }
    current += text[index];
  }
  statements.push(current.trim());
  return statements.filter((statement) => statement.length > 0);
}

/**
 * Waits until another backend of this database is blocked on an advisory lock,
 * i.e. the migration really is racing the open transaction rather than having
 * finished before it.
 */
async function waitUntilMigrationBlocks(
  executor: { unsafe: (query: string) => Promise<unknown> },
): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const [{ waiting }] = (await executor.unsafe(
      `SELECT count(*)::int AS waiting FROM pg_locks
       WHERE locktype = 'advisory' AND NOT granted
         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    )) as { waiting: number }[];
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the migration never blocked on the oid alias lock');
}

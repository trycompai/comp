-- Microsoft account identifiers: give every 1.6 `sub` Account row its 1.7 `oid`
-- alias.
--
-- 1.6 keyed a Microsoft login on the Entra `sub` (the stock provider returned
-- `user.id = sub`), and every Account row this application stored holds that
-- value. 1.7 keys it on `oid` (`accountSubject: ({ profile }) => profile.oid` in
-- @better-auth/core's social-providers/microsoft-entra-id), so without an alias
-- a 1.7 pod finds no account for the sign-in and answers "account not linked".
--
-- Each 1.6 row carries the plaintext id token Microsoft issued, whose payload
-- holds both claims, so the move needs nothing from Microsoft: it is our own
-- stored, previously verified tokens. This file deliberately does NOT re-verify
-- the JWT — it was verified by this server when the sign-in stored it — it only
-- reads the payload.
--
-- Additive and idempotent, expand only:
--   * it CREATES an alias row beside the 1.6 row and never updates or deletes
--     one, because a 1.6 pod may still be serving and resolves the user by `sub`;
--   * a second run inserts nothing;
--   * it takes the same transaction-scoped advisory lock as the runtime adopter
--     before it checks for an existing `oid` row, so this migration running
--     beside a deploy cannot insert a duplicate alias (see the lock below);
--   * a token that cannot be decoded is skipped (the runtime adoption in
--     apps/api/src/auth/microsoft-account-id.ts covers those rows at sign-in);
--   * an `oid` that any Account row already holds is skipped, never duplicated
--     and never merged across users.

BEGIN;

-- Session-local helper: the id token's payload as JSON, or NULL when it cannot
-- be decoded at all (missing token, no dot, bad base64url, not JSON). One bad
-- row must not abort the migration, so every failure returns NULL and the row is
-- skipped by the query below.
CREATE OR REPLACE FUNCTION pg_temp.jwt_payload_claims(token text)
RETURNS jsonb AS $$
DECLARE
    payload text;
    padded text;
BEGIN
    IF token IS NULL OR position('.' IN token) = 0 THEN
        RETURN NULL;
    END IF;
    payload := translate(split_part(token, '.', 2), '-_', '+/');
    padded := payload || repeat('=', (4 - length(payload) % 4) % 4);
    RETURN convert_from(decode(padded, 'base64'), 'UTF8')::jsonb;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Serialise the `oid` identity against the runtime adopter in
-- apps/api/src/auth/microsoft-account-id.ts. Both take this transaction-scoped
-- advisory lock before they check for an existing `oid` row, so the snapshot
-- check in the INSERT below cannot commit a duplicate beside a row the adopter
-- inserts at the same moment — and the adopter cannot insert one beside this
-- INSERT either. The key is fixed on purpose: every writer takes turns. This
-- statement stands alone so the INSERT that follows takes its snapshot after
-- the lock is granted, i.e. after the other writer committed.
SELECT pg_advisory_xact_lock(hashtext('comp:microsoft-oid-alias'));

WITH microsoft_claims AS (
    SELECT
        account."id",
        account."userId",
        account."accountId",
        account."accessToken",
        account."refreshToken",
        account."idToken",
        account."scope",
        account."accessTokenExpiresAt",
        account."refreshTokenExpiresAt",
        account."createdAt",
        pg_temp.jwt_payload_claims(account."idToken") AS claims
    FROM "Account" AS account
    WHERE account."providerId" = 'microsoft'
      AND account."idToken" IS NOT NULL
),
eligible AS (
    -- The token's own `sub` must name the row it sits on, and it must carry an
    -- `oid` that is a different key. Anything else is not this row's user.
    SELECT *
    FROM microsoft_claims
    WHERE claims IS NOT NULL
      AND claims ->> 'sub' = "accountId"
      AND claims ->> 'oid' IS NOT NULL
      AND length(claims ->> 'oid') > 0
      AND claims ->> 'oid' <> "accountId"
),
unambiguous AS (
    -- One `oid` claimed by two different users is a merge decision for a human:
    -- skip it rather than pick a winner.
    SELECT eligible.*
    FROM eligible
    WHERE NOT EXISTS (
        SELECT 1
        FROM eligible AS other
        WHERE other.claims ->> 'oid' = eligible.claims ->> 'oid'
          AND other."userId" <> eligible."userId"
    )
)

INSERT INTO "Account" (
    "accountId",
    "providerId",
    "userId",
    "accessToken",
    "refreshToken",
    "idToken",
    "accessTokenExpiresAt",
    "refreshTokenExpiresAt",
    "scope",
    "password",
    "createdAt",
    "updatedAt"
)
SELECT DISTINCT ON (unambiguous.claims ->> 'oid')
    unambiguous.claims ->> 'oid',
    'microsoft',
    unambiguous."userId",
    unambiguous."accessToken",
    unambiguous."refreshToken",
    unambiguous."idToken",
    unambiguous."accessTokenExpiresAt",
    unambiguous."refreshTokenExpiresAt",
    unambiguous."scope",
    -- The login is the provider's, so the alias carries no password either.
    NULL,
    now(),
    now()
FROM unambiguous
WHERE NOT EXISTS (
    -- An `oid` row of ANY user blocks the insert: an existing key that belongs
    -- to somebody else is left for a human, never duplicated.
    SELECT 1
    FROM "Account" AS existing
    WHERE existing."providerId" = 'microsoft'
      AND existing."accountId" = unambiguous.claims ->> 'oid'
)
ORDER BY
    unambiguous.claims ->> 'oid',
    unambiguous."createdAt",
    unambiguous."id";

COMMIT;

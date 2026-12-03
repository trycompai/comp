-- better-auth 1.7 OAuth provider tables for the hosted MCP authorization server.
--
-- ADDITIVE ONLY. The 1.6 tables ("oauth_application", "oauth_access_token",
-- "oauth_consent") are left untouched: a 1.6 instance still reads and writes
-- them, so a rolling deploy keeps working. The 1.7 provider resolves the new
-- tables through the `schema` option in
-- apps/api/src/auth/mcp-oauth-provider-options.ts.
--
-- Column names and shapes mirror @better-auth/oauth-provider 1.7's schema
-- (node_modules/@better-auth/oauth-provider/dist/authorize-*.mjs, "src/schema.ts").
--
-- The copy at the end makes every 1.6 OAuth client an 1.7 client, so an
-- existing MCP client keeps its client_id and secret and needs no
-- re-registration. Tokens are NOT copied: the API resolves 1.6 access tokens
-- from the 1.6 table, and adopts a 1.6 refresh token on its first use.

BEGIN;

CREATE TABLE "oauth_client" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('ocl'::text),
    "clientId" TEXT NOT NULL,
    "clientSecret" TEXT,
    "clientDiscoveryId" TEXT,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "skipConsent" BOOLEAN,
    "enableEndSession" BOOLEAN,
    "subjectType" TEXT,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "clientCredentialsScopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),
    "name" TEXT,
    "uri" TEXT,
    "icon" TEXT,
    "contacts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "tos" TEXT,
    "policy" TEXT,
    "softwareId" TEXT,
    "softwareVersion" TEXT,
    "softwareStatement" TEXT,
    "redirectUris" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "postLogoutRedirectUris" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "backchannelLogoutUri" TEXT,
    "backchannelLogoutSessionRequired" BOOLEAN,
    "tokenEndpointAuthMethod" TEXT,
    "applicationType" TEXT,
    "jwks" TEXT,
    "jwksUri" TEXT,
    "grantTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "responseTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "requirePKCE" BOOLEAN,
    "dpopBoundAccessTokens" BOOLEAN NOT NULL DEFAULT false,
    "referenceId" TEXT,
    "metadata" JSONB,
    "legacySourceId" TEXT,
    CONSTRAINT "oauth_client_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "oauth_client_clientId_key" ON "oauth_client"("clientId");
CREATE INDEX "oauth_client_userId_idx" ON "oauth_client"("userId");

CREATE TABLE "oauth_resource" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('ors'::text),
    "identifier" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accessTokenTtl" INTEGER,
    "refreshTokenTtl" INTEGER,
    "signingAlgorithm" TEXT,
    "signingKeyId" TEXT,
    "allowedScopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "customClaims" JSONB,
    "dpopBoundAccessTokensRequired" BOOLEAN NOT NULL DEFAULT false,
    "disabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),
    "policyVersion" INTEGER NOT NULL DEFAULT 1,
    "metadata" JSONB,
    CONSTRAINT "oauth_resource_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "oauth_resource_identifier_key" ON "oauth_resource"("identifier");

CREATE TABLE "oauth_client_resource" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('ocr'::text),
    "clientId" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "oauth_client_resource_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "oauth_client_resource_clientId_resourceId_key" ON "oauth_client_resource"("clientId", "resourceId");
CREATE INDEX "oauth_client_resource_clientId_idx" ON "oauth_client_resource"("clientId");
CREATE INDEX "oauth_client_resource_resourceId_idx" ON "oauth_client_resource"("resourceId");

CREATE TABLE "oauth_refresh_token" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('ort'::text),
    "token" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "sessionId" TEXT,
    "userId" TEXT NOT NULL,
    "referenceId" TEXT,
    "authorizationCodeId" TEXT,
    "resources" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "requestedUserInfoClaims" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked" TIMESTAMP(3),
    "rotatedAt" TIMESTAMP(3),
    "rotationReplayResponse" TEXT,
    "rotationReplayExpiresAt" TIMESTAMP(3),
    "authTime" TIMESTAMP(3),
    "confirmation" JSONB,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    CONSTRAINT "oauth_refresh_token_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "oauth_refresh_token_token_key" ON "oauth_refresh_token"("token");
CREATE INDEX "oauth_refresh_token_clientId_idx" ON "oauth_refresh_token"("clientId");
CREATE INDEX "oauth_refresh_token_sessionId_idx" ON "oauth_refresh_token"("sessionId");
CREATE INDEX "oauth_refresh_token_userId_idx" ON "oauth_refresh_token"("userId");
CREATE INDEX "oauth_refresh_token_authorizationCodeId_idx" ON "oauth_refresh_token"("authorizationCodeId");

CREATE TABLE "oauth_access_token_v2" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('oav'::text),
    "token" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "sessionId" TEXT,
    "userId" TEXT,
    "referenceId" TEXT,
    "authorizationCodeId" TEXT,
    "resources" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "requestedUserInfoClaims" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "refreshId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked" TIMESTAMP(3),
    "confirmation" JSONB,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    CONSTRAINT "oauth_access_token_v2_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "oauth_access_token_v2_token_key" ON "oauth_access_token_v2"("token");
CREATE INDEX "oauth_access_token_v2_clientId_idx" ON "oauth_access_token_v2"("clientId");
CREATE INDEX "oauth_access_token_v2_sessionId_idx" ON "oauth_access_token_v2"("sessionId");
CREATE INDEX "oauth_access_token_v2_userId_idx" ON "oauth_access_token_v2"("userId");
CREATE INDEX "oauth_access_token_v2_authorizationCodeId_idx" ON "oauth_access_token_v2"("authorizationCodeId");
CREATE INDEX "oauth_access_token_v2_refreshId_idx" ON "oauth_access_token_v2"("refreshId");

CREATE TABLE "oauth_consent_v2" (
    "id" TEXT NOT NULL DEFAULT generate_prefixed_cuid('ocn'::text),
    "clientId" TEXT NOT NULL,
    "userId" TEXT,
    "referenceId" TEXT,
    "resources" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "requestedUserInfoClaims" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "oauth_consent_v2_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "oauth_consent_v2_clientId_idx" ON "oauth_consent_v2"("clientId");
CREATE INDEX "oauth_consent_v2_userId_idx" ON "oauth_consent_v2"("userId");

CREATE TABLE "oauth_client_assertion" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "oauth_client_assertion_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauth_client"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "oauth_resource"("identifier") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauth_client"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oauth_access_token_v2" ADD CONSTRAINT "oauth_access_token_v2_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauth_client"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "oauth_access_token_v2" ADD CONSTRAINT "oauth_access_token_v2_refreshId_fkey" FOREIGN KEY ("refreshId") REFERENCES "oauth_refresh_token"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "oauth_consent_v2" ADD CONSTRAINT "oauth_consent_v2_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "oauth_client"("clientId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Copy every 1.6 OAuth client, so existing MCP clients keep working ────────
-- clientSecret: 1.6 stored it in plaintext. The copy keeps the value behind an
-- explicit `legacy-plain:` marker that the provider's custom `decrypt`
-- (apps/api/src/auth/mcp-client-secret.ts) accepts, so the secret is never
-- re-typed and no boot-time write is needed. New secrets are encrypted with
-- SECRET_KEY by that same module.
--
-- Public clients: 1.6 stored `type='public'` with an EMPTY secret, not NULL
-- (1.6.23 dist/plugins/mcp/index.mjs:630-643) and waived the secret check for
-- that type (`:416-431`). Such a client is copied with no secret and
-- `token_endpoint_auth_method='none'`, which is the 1.7 shape for a public
-- client. Treating only NULL as public would make it a confidential client
-- with an empty secret, which the 1.7 provider refuses to authenticate
-- (dist/utils-D6Hp4Qd_.mjs:645-654).
--
-- tokenEndpointAuthMethod: 1.6 accepted both client_secret_basic and
-- client_secret_post for a client with a secret. 1.7 accepts exactly one, so
-- the copy names basic and the API's compat middleware moves a body-supplied
-- secret into a Basic header (apps/api/src/auth/mcp-legacy-request.middleware.ts).
--
-- scopes/grantTypes/responseTypes: 1.6 kept no per-client scopes and advertised
-- exactly this set; keep the same values so a token request that omits `scope`
-- does not silently widen or narrow.
--
-- requirePKCE false: 1.6 validated a code_challenge when one was sent and did
-- not require one (its `requirePKCE` option was unset), so the copy does the
-- same. 1.7 still enforces PKCE for an `offline_access` request on its own.
CREATE FUNCTION pg_temp.try_jsonb(candidate TEXT) RETURNS JSONB
LANGUAGE plpgsql AS $$
BEGIN
    RETURN candidate::jsonb;
EXCEPTION WHEN others THEN
    RETURN NULL;
END;
$$;

-- SQL replay of this file is not idempotent, and is not required to be:
-- Prisma's migration ledger applies each migration once, the same guarantee
-- every other migration in this repository relies on. The final SELECT is
-- repeat-safe on its own, so re-running the client copy inserts nothing twice.
INSERT INTO "oauth_client" (
    "id",
    "clientId",
    "clientSecret",
    "name",
    "icon",
    "redirectUris",
    "applicationType",
    "disabled",
    "userId",
    "metadata",
    "scopes",
    "grantTypes",
    "responseTypes",
    "tokenEndpointAuthMethod",
    "requirePKCE",
    "createdAt",
    "updatedAt",
    "legacySourceId"
)
SELECT
    generate_prefixed_cuid('ocl'::text),
    application."clientId",
    CASE
        WHEN application."type" = 'public'
            OR application."clientSecret" IS NULL
            OR application."clientSecret" = '' THEN NULL
        ELSE 'legacy-plain:' || application."clientSecret"
    END,
    application."name",
    application."icon",
    string_to_array(application."redirectUrls", ','),
    application."type",
    COALESCE(application."disabled", false),
    application."userId",
    pg_temp.try_jsonb(application."metadata"),
    ARRAY['openid', 'profile', 'email', 'offline_access'],
    ARRAY['authorization_code', 'refresh_token'],
    ARRAY['code'],
    CASE
        WHEN application."type" = 'public'
            OR application."clientSecret" IS NULL
            OR application."clientSecret" = '' THEN 'none'
        ELSE 'client_secret_basic'
    END,
    false,
    application."createdAt",
    application."updatedAt",
    application."id"
FROM "oauth_application" AS application
WHERE NOT EXISTS (
    SELECT 1
    FROM "oauth_client" AS existing
    WHERE existing."clientId" = application."clientId"
);

DROP FUNCTION pg_temp.try_jsonb(TEXT);

COMMIT;

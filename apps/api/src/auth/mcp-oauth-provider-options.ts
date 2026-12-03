import type { mcp } from '@better-auth/mcp';
import { mcpClientSecretStore } from './mcp-client-secret';

/**
 * Options for the hosted-MCP OAuth provider (`@better-auth/mcp` 1.7).
 *
 * Kept out of auth.server.ts so the option set is one testable value, and so the
 * resource identifier used by the plugin, by the protected-resource document the
 * API serves, and by the guard's expectations cannot drift.
 */

/** The scopes 1.6 advertised and accepted; unchanged so no client re-requests. */
export const MCP_OAUTH_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
] as const;

/**
 * The canonical MCP resource identifier (RFC 8707 / RFC 9728).
 *
 * MCP_RESOURCE_URL when the environment sets it (the Gram-hosted MCP server
 * URL); otherwise BASE_URL, which is what the 1.6 provider advertised as its
 * resource (evidence/flows/out-main/discovery-protected-resource.json) and is a
 * valid absolute URL in every environment this runs in. 1.7 requires an
 * absolute URL with no query or fragment and rejects the plugin at boot
 * otherwise (@better-auth/mcp dist/index.mjs `validateMcpResource`).
 */
export function resolveMcpResource({
  env = process.env,
}: { env?: NodeJS.ProcessEnv } = {}): string {
  const configured = env.MCP_RESOURCE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return (env.BASE_URL?.trim() || 'http://localhost:3333').replace(/\/+$/, '');
}

/**
 * The OAuth issuer, which is also the provider's `ctx.baseURL`: with
 * `disableJwtPlugin` the provider uses the base URL, i.e. BASE_URL plus the auth
 * base path (@better-auth/oauth-provider 1.7.7 dist/authorize-K1WHCNih.mjs
 * `getIssuer`). 1.6 advertised the bare origin instead; 1.7 callers read it
 * from discovery, and the guard never compares it.
 */
export function resolveMcpOAuthIssuer({
  env = process.env,
}: { env?: NodeJS.ProcessEnv } = {}): string {
  const base = (env.BASE_URL?.trim() || 'http://localhost:3333').replace(
    /\/+$/,
    '',
  );
  return `${base}/api/auth`;
}

/**
 * better-auth model name → the Prisma model this app has.
 *
 * The provider resolves its tables by better-auth's model names
 * (`oauthAccessToken`, …), and two of those names collide with the 1.6 tables
 * that stay live during a rolling deploy, so the 1.7 tables have their own
 * Prisma models in packages/db/prisma/schema/auth.prisma.
 *
 * It MUST be passed to the plugin, not only to `betterAuth()`: the provider
 * merges the mapping into its own schema in init
 * (@better-auth/oauth-provider 1.7.7 dist/authorize-K1WHCNih.mjs:5234 —
 * `mergeSchema(structuredClone(schema), opts?.schema)`), and the root `schema`
 * option only reaches the core tables.
 */
export const MCP_OAUTH_MODEL_NAMES = {
  oauthClient: { modelName: 'OauthClient' },
  oauthResource: { modelName: 'OauthResource' },
  oauthClientResource: { modelName: 'OauthClientResource' },
  oauthRefreshToken: { modelName: 'OauthRefreshToken' },
  oauthAccessToken: { modelName: 'OauthAccessTokenV2' },
  oauthConsent: { modelName: 'OauthConsentV2' },
  oauthClientAssertion: { modelName: 'OauthClientAssertion' },
} as const;

export interface McpOAuthPages {
  loginPage: string;
  consentPage: string;
}

/**
 * Where the provider sends the user to sign in and to approve. Same values as
 * the 1.6 configuration: the app's sign-in page and its consent page.
 */
export function resolveMcpOAuthPages({
  env = process.env,
}: { env?: NodeJS.ProcessEnv } = {}): McpOAuthPages {
  const appUrl = env.NEXT_PUBLIC_APP_URL ?? 'https://app.trycomp.ai';
  return {
    loginPage: env.MCP_OAUTH_LOGIN_PAGE || `${appUrl}/auth`,
    consentPage: `${appUrl}/oauth/consent`,
  };
}

export function buildMcpOAuthProviderOptions({
  env = process.env,
}: { env?: NodeJS.ProcessEnv } = {}): Parameters<typeof mcp>[0] {
  const { loginPage, consentPage } = resolveMcpOAuthPages({ env });
  const resource = resolveMcpResource({ env });
  return {
    loginPage,
    consentPage,
    resource,
    // The resource is a first-class row, seeded at boot. It must be passed as an
    // object with `allowedScopes`: the seed writes `allowedScopes: null` for a
    // plain string resource (`buildResourceRow` in
    // @better-auth/oauth-provider 1.7.7 dist/authorize-K1WHCNih.mjs), and a
    // Prisma `String[]` column cannot hold null.
    resources: [
      {
        identifier: resource,
        name: 'Comp AI MCP',
        allowedScopes: [...MCP_OAUTH_SCOPES],
      },
    ],
    scopes: [...MCP_OAUTH_SCOPES],

    // Opaque access tokens only: the Nest guard resolves a token from the
    // database, so a revoke takes effect at once and no JWKS is needed.
    disableJwtPlugin: true,
    storeTokens: 'hashed',
    storeClientSecret: mcpClientSecretStore,

    // 1.6 lifetimes, kept so nothing expires earlier or later than before:
    // access 1 h, refresh 7 days, and an id_token that lived as long as the
    // access token (1.7 would otherwise default it to 10 h).
    accessTokenExpiresIn: 3600,
    refreshTokenExpiresIn: 604800,
    idTokenExpiresIn: 3600,
    codeExpiresIn: 600,
    // Strict rotation: a rotated refresh token cannot be replayed, matching 1.6.
    refreshTokenReuseInterval: 0,

    // Dynamic client registration stays off, as in 1.6. Gram's OAuth proxy
    // registers clients itself and presents one static client, which the
    // migration copies into oauth_client.
    allowDynamicClientRegistration: false,
    allowUnauthenticatedClientRegistration: false,
    // Registering a client while signed in is a separate endpoint from DCR
    // (@better-auth/oauth-provider dist/authorize-K1WHCNih.mjs:2676
    // /oauth2/create-client). No user in this deployment may create clients,
    // and none may edit the resource or client rows through the admin
    // endpoints (no `resourcePrivileges` means any session is allowed).
    clientPrivileges: () => false,
    resourcePrivileges: () => false,

    // Every configured client may request the MCP resource without an
    // oauth_client_resource row. With DCR off, all clients are ones this
    // deployment created, so the per-client link adds no authority and would
    // need a boot-time write per client.
    enforcePerClientResources: false,

    // DPoP stays off: the guard verifies an opaque row and has no proof to
    // check, so advertising no algorithm keeps clients from requesting a
    // binding nothing verifies.
    dpop: { signingAlgorithms: [] },

    schema: MCP_OAUTH_MODEL_NAMES,
  };
}

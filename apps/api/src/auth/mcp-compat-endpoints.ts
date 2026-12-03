import type { NextFunction, Request, Response } from 'express';
import { readBearerToken, resolveMcpAccessToken } from './mcp-access-token';
import {
  MCP_OAUTH_SCOPES,
  resolveMcpOAuthIssuer,
  resolveMcpResource,
} from './mcp-oauth-provider-options';

/**
 * The two 1.6 MCP endpoints 1.7 does not serve at all.
 *
 * - `GET /api/auth/mcp/get-session` returned the OAuth access-token row. 1.6
 *   implemented it as `auth.api.getMcpSession`; @better-auth/mcp 1.7 exposes no
 *   such API, so the row is resolved here.
 * - `GET /api/auth/.well-known/oauth-protected-resource` is RFC 9728 metadata.
 *   1.7 serves it only at the server root (`/.well-known/…`), because the
 *   document describes a resource, not the auth base path
 *   (@better-auth/mcp 1.7.7 dist/index.mjs, PROTECTED_RESOURCE_METADATA_PATH).
 *   The Nest wrapper forwards only `/api/auth/*` to better-auth, so the root
 *   path never reaches it and 1.6 callers use the `/api/auth` form.
 */

export const AUTH_BASE_PATH = '/api/auth';
export const MCP_GET_SESSION_PATH = `${AUTH_BASE_PATH}/mcp/get-session`;
export const MCP_PROTECTED_RESOURCE_PATH = `${AUTH_BASE_PATH}/.well-known/oauth-protected-resource`;

/** Scopes that describe the authorization server, not the protected resource. */
const AUTHORIZATION_SERVER_ONLY_SCOPES = new Set([
  'openid',
  'profile',
  'email',
  'phone',
  'address',
  'offline_access',
]);

/**
 * The RFC 9728 document, with the same fields @better-auth/mcp publishes at the
 * root path: `resource`, `authorization_servers`, `bearer_methods_supported`,
 * `dpop_signing_alg_values_supported`, and `scopes_supported` only when a
 * scope applies to the resource itself.
 */
export function buildProtectedResourceMetadata({
  env = process.env,
}: { env?: NodeJS.ProcessEnv } = {}): Record<string, unknown> {
  const resource = resolveMcpResource({ env });
  const resourceScopes = MCP_OAUTH_SCOPES.filter(
    (scope) => !AUTHORIZATION_SERVER_ONLY_SCOPES.has(scope),
  );
  return {
    resource,
    authorization_servers: [resolveMcpOAuthIssuer({ env })],
    bearer_methods_supported: ['header'],
    dpop_signing_alg_values_supported: [],
    ...(resourceScopes.length > 0 ? { scopes_supported: resourceScopes } : {}),
  };
}

function normalizedPath(req: Request): string {
  return req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
}

/**
 * Express handler for the 1.6 get-session body: the access-token row as 1.6
 * shaped it. A 1.7 row keeps only a refresh-token hash, so `refreshToken` is
 * null there rather than a value this API cannot produce.
 */
export function mcpCompatEndpoints(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  // Express 4 does not await a handler, so a rejection would hang the request.
  handleCompatRequest({ req, res, next }).catch(next);
}

async function handleCompatRequest({
  req,
  res,
  next,
}: {
  req: Request;
  res: Response;
  next: NextFunction;
}): Promise<void> {
  const path = normalizedPath(req);

  if (path === MCP_PROTECTED_RESOURCE_PATH) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      res.status(405).end();
      return;
    }
    res.status(200).json(buildProtectedResourceMetadata());
    return;
  }

  if (path !== MCP_GET_SESSION_PATH) {
    next();
    return;
  }

  // 1.6 registered this as a GET-only endpoint; any other method was a 404/405
  // there, not a session lookup.
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).end();
    return;
  }

  const token = readBearerToken({ headers: new Headers(toNodeHeaders(req)) });
  if (!token) {
    // 1.6 answered a request without a credential with `null` and a Bearer
    // challenge (1.6.23 dist/plugins/mcp/index.mjs:683-704), which is how the
    // MCP client learned to sign in again.
    res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(200).json(null);
    return;
  }

  const session = await resolveMcpAccessToken({ token });
  if (!session) {
    // An unknown or expired token is `null` with status 200, as in 1.6.
    res.status(200).json(null);
    return;
  }

  res.status(200).json({
    accessToken: token,
    refreshToken: session.legacyRefreshToken,
    accessTokenExpiresAt: session.accessTokenExpiresAt.toISOString(),
    refreshTokenExpiresAt: session.refreshTokenExpiresAt?.toISOString() ?? null,
    clientId: session.clientId,
    userId: session.userId,
    scopes: session.scopes.join(' '),
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
    id: session.id,
  });
}

/** Node's request headers as a fetch `Headers` (name casing normalised). */
function toNodeHeaders(req: Request): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers[name] = value;
    else if (Array.isArray(value)) headers[name] = value.join(', ');
  }
  return headers;
}

import { createHash } from 'node:crypto';
import { db } from '@db';

/**
 * Resolves an MCP OAuth access token from an incoming bearer credential.
 *
 * WHY THIS EXISTS
 * ---------------
 * 1.6 resolved the token inside better-auth with `auth.api.getMcpSession`;
 * @better-auth/mcp 1.7 has no such API (its entry points verify a JWT), and our
 * access tokens are opaque rows. So the lookup the provider itself performs is
 * done here: hash the presented token, find the row, check liveness.
 *
 * The hash is `base64url(SHA-256(token))` without padding — the provider's
 * `defaultHasher` (@better-auth/oauth-provider 1.7.7 dist/utils-D6Hp4Qd_.mjs:422-428),
 * which is also what `storeTokens: 'hashed'` writes.
 *
 * A 1.7 row that exists is terminal: revoked, expired, or issued to a disabled
 * client resolves to null and does NOT fall through to the 1.6 table, whose
 * source row may still carry the same token.
 */

export interface McpAccessTokenSession {
  id: string;
  userId: string;
  clientId: string;
  scopes: string[];
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date | null;
  /** 1.6 kept the refresh token on the access-token row; 1.7 keeps only a hash. */
  legacyRefreshToken: string | null;
  createdAt: Date;
  /**
   * 1.6's get-session returned the row's `updatedAt`. The 1.7 table has no
   * such column, so a 1.7 row reports its creation as its last write.
   */
  updatedAt: Date;
}

/** The bearer credential from a `Headers`, or null when there is none. */
export function readBearerToken({
  headers,
}: {
  headers: Headers;
}): string | null {
  const authorization = headers.get('authorization');
  if (!authorization) return null;

  const [scheme, ...rest] = authorization.trim().split(/\s+/);
  if (scheme.toLowerCase() !== 'bearer') return null;

  const token = rest.join(' ');
  return token.length > 0 ? token : null;
}

/** `base64url(SHA-256(value))` — the provider's token hash. */
export function hashMcpToken({ token }: { token: string }): string {
  return createHash('sha256').update(token).digest('base64url');
}

function isDpopBound(confirmation: unknown): boolean {
  if (typeof confirmation !== 'object' || confirmation === null) return false;
  const jkt = (confirmation as { jkt?: unknown }).jkt;
  return typeof jkt === 'string' && jkt.length > 0;
}

export async function resolveMcpAccessToken({
  token,
  database = db,
}: {
  token: string;
  database?: typeof db;
}): Promise<McpAccessTokenSession | null> {
  if (token.length === 0) return null;

  const current = await database.oauthAccessTokenV2.findUnique({
    where: { token: hashMcpToken({ token }) },
    select: {
      id: true,
      userId: true,
      clientId: true,
      scopes: true,
      expiresAt: true,
      revoked: true,
      confirmation: true,
      createdAt: true,
      refresh: { select: { expiresAt: true, revoked: true } },
      client: { select: { disabled: true } },
    },
  });

  if (current) {
    // A row with no userId is a client-credentials token, not a person; a
    // disabled client is one an operator cut off, and its outstanding tokens
    // stop with it. A DPoP-bound token is refused rather than downgraded to a
    // plain bearer token the caller never proved possession of.
    if (
      !current.userId ||
      current.revoked !== null ||
      current.client?.disabled === true ||
      isDpopBound(current.confirmation) ||
      current.expiresAt.getTime() <= Date.now()
    ) {
      return null;
    }
    return {
      id: current.id,
      userId: current.userId,
      clientId: current.clientId,
      scopes: current.scopes,
      accessTokenExpiresAt: current.expiresAt,
      refreshTokenExpiresAt:
        current.refresh && current.refresh.revoked === null
          ? current.refresh.expiresAt
          : null,
      legacyRefreshToken: null,
      createdAt: current.createdAt,
      updatedAt: current.createdAt,
    };
  }

  return resolveLegacyMcpAccessToken({ token, database });
}

/**
 * The 1.6 row for this token, or null. 1.6 stored the token in plaintext and
 * kept its refresh token on the same row; a revoke deleted the row, so presence
 * is liveness (expiry is still checked, as 1.6's own handler checked it).
 */
async function resolveLegacyMcpAccessToken({
  token,
  database,
}: {
  token: string;
  database: typeof db;
}): Promise<McpAccessTokenSession | null> {
  const row = await database.oauthAccessToken.findUnique({
    where: { accessToken: token },
    select: {
      id: true,
      userId: true,
      clientId: true,
      scopes: true,
      accessTokenExpiresAt: true,
      refreshToken: true,
      refreshTokenExpiresAt: true,
      createdAt: true,
      updatedAt: true,
      application: { select: { disabled: true } },
    },
  });

  if (!row?.userId) return null;
  if (row.application?.disabled === true) return null;
  if (row.accessTokenExpiresAt.getTime() <= Date.now()) return null;

  return {
    id: row.id,
    userId: row.userId,
    clientId: row.clientId,
    scopes: row.scopes.split(' ').filter((scope) => scope.length > 0),
    accessTokenExpiresAt: row.accessTokenExpiresAt,
    refreshTokenExpiresAt: row.refreshTokenExpiresAt,
    legacyRefreshToken: row.refreshToken,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

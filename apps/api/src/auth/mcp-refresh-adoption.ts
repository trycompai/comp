import { db } from '@db';
import { hashMcpToken } from './mcp-access-token';

/**
 * Adopts a refresh token that a 1.6 instance issued.
 *
 * 1.6 kept access and refresh tokens on one plaintext row; 1.7 looks a refresh
 * token up as a hash in `oauth_refresh_token` and rotates it there
 * (@better-auth/oauth-provider 1.7.7 dist/introspect-CNR06Oy3.mjs:2101-2135).
 * Without this step a 1.6 refresh token would answer `invalid_grant` and the
 * MCP client would drop its grant.
 *
 * Runs before the provider handles the token request: it writes the matching
 * 1.7 row and deletes the 1.6 row, so the token cannot be used twice, then the
 * provider rotates the new row normally.
 */
export async function adoptLegacyRefreshToken({
  refreshToken,
  clientId,
  database = db,
}: {
  refreshToken: string;
  clientId: string;
  database?: typeof db;
}): Promise<boolean> {
  if (refreshToken.length === 0 || clientId.length === 0) return false;

  const hashedToken = hashMcpToken({ token: refreshToken });

  const alreadyAdopted = await database.oauthRefreshToken.findUnique({
    where: { token: hashedToken },
    select: { id: true },
  });
  if (alreadyAdopted) return false;

  const legacy = await database.oauthAccessToken.findUnique({
    where: { refreshToken },
    select: {
      clientId: true,
      userId: true,
      scopes: true,
      refreshTokenExpiresAt: true,
    },
  });
  if (!legacy?.userId) return false;
  if (legacy.clientId !== clientId) return false;
  if (legacy.refreshTokenExpiresAt.getTime() <= Date.now()) return false;

  const client = await database.oauthClient.findUnique({
    where: { clientId },
    select: { disabled: true },
  });
  if (!client || client.disabled) return false;

  try {
    await database.$transaction([
      database.oauthRefreshToken.create({
        data: {
          token: hashedToken,
          clientId,
          userId: legacy.userId,
          scopes: legacy.scopes.split(' ').filter((scope) => scope.length > 0),
          expiresAt: legacy.refreshTokenExpiresAt,
          createdAt: new Date(),
        },
      }),
      database.oauthAccessToken.delete({ where: { refreshToken } }),
    ]);
  } catch (error) {
    // A concurrent request adopted the same token first: the unique index on
    // the hash rejects this insert (P2002), and the row it needs is now there.
    // If that request also deleted the 1.6 row first, this request's delete
    // finds nothing (P2025) for the same reason.
    if (isPrismaError({ error, codes: ['P2002', 'P2025'] })) return true;
    throw error;
  }

  return true;
}

function isPrismaError({
  error,
  codes,
}: {
  error: unknown;
  codes: string[];
}): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

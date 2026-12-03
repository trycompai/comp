import { timingSafeEqual } from 'node:crypto';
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
 * The 1.6 row is not proof of a live grant on its own. 1.6 wrote a refresh
 * value even when the grant never included `offline_access`
 * (1.6.23 dist/plugins/mcp/index.mjs:452-468) and rejected a refresh of a grant
 * whose consent was withdrawn at the token endpoint
 * (apps/api/src/auth/mcp-oauth-hooks.ts on `main`, `assertGrantApproved`), and
 * the 1.7 provider re-checks neither
 * (dist/introspect-CNR06Oy3.mjs:2100-2184). So adoption repeats both checks,
 * and it authenticates the client first: a request with the right token but a
 * wrong secret must not move the grant out of a table the old pods still use.
 *
 * Runs before the provider handles the token request: it writes the matching
 * 1.7 row and deletes the 1.6 row, so the token cannot be used twice, then the
 * provider rotates the new row normally.
 */
export async function adoptLegacyRefreshToken({
  refreshToken,
  clientId,
  clientSecret,
  database = db,
}: {
  refreshToken: string;
  clientId: string;
  clientSecret: string | null;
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

  const scopes = legacy.scopes.split(' ').filter((scope) => scope.length > 0);
  if (!scopes.includes('offline_access')) return false;

  const client = await database.oauthClient.findUnique({
    where: { clientId },
    select: { disabled: true },
  });
  if (!client || client.disabled) return false;

  if (!(await isAuthenticatedClient({ database, clientId, clientSecret }))) {
    return false;
  }
  if (
    !(await hasApprovedConsent({ database, clientId, userId: legacy.userId }))
  ) {
    return false;
  }

  try {
    await database.$transaction([
      database.oauthRefreshToken.create({
        data: {
          token: hashedToken,
          clientId,
          userId: legacy.userId,
          scopes,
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

/**
 * Whether the presented secret is the 1.6 client's. A 1.6 public client waived
 * the secret check (1.6.23 dist/plugins/mcp/index.mjs:416-431) and stored
 * `''`; every other client compared its plaintext secret.
 */
async function isAuthenticatedClient({
  database,
  clientId,
  clientSecret,
}: {
  database: typeof db;
  clientId: string;
  clientSecret: string | null;
}): Promise<boolean> {
  const application = await database.oauthApplication.findUnique({
    where: { clientId },
    select: { type: true, clientSecret: true },
  });
  if (!application) return false;
  if (application.type === 'public') return true;
  if (!application.clientSecret || !clientSecret) return false;

  const expected = Buffer.from(application.clientSecret, 'utf8');
  const presented = Buffer.from(clientSecret, 'utf8');
  if (expected.length !== presented.length) return false;
  return timingSafeEqual(expected, presented);
}

/** The 1.6 consent row an operator can still see and withdraw. */
async function hasApprovedConsent({
  database,
  clientId,
  userId,
}: {
  database: typeof db;
  clientId: string;
  userId: string;
}): Promise<boolean> {
  const consent = await database.oauthConsent.findFirst({
    where: { clientId, userId, consentGiven: true },
    select: { id: true },
  });
  return consent !== null;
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

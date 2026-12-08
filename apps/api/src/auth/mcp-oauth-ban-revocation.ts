import { db } from '@db';

/**
 * Whether a user is banned right now. Mirrors the better-auth admin plugin: a
 * ban whose `banExpires` lies in the past no longer counts.
 */
export function isUserBanned({
  banned,
  banExpires,
  now = new Date(),
}: {
  banned: boolean | null;
  banExpires: Date | null;
  now?: Date;
}): boolean {
  if (!banned) return false;
  if (!banExpires) return true;
  return banExpires.getTime() > now.getTime();
}

/**
 * Deletes every MCP OAuth access token, refresh token and consent of a banned
 * user (1.6 and 1.7 tables), so neither the access token nor the refresh grant
 * keeps working. Does nothing unless the user is banned now.
 */
export async function revokeMcpOAuthGrantsOfBannedUser({
  userId,
  database = db,
}: {
  userId: string;
  database?: typeof db;
}): Promise<boolean> {
  const user = await database.user.findUnique({
    where: { id: userId },
    select: { banned: true, banExpires: true },
  });
  if (!user || !isUserBanned(user)) return false;

  await database.$transaction([
    database.oauthAccessTokenV2.deleteMany({ where: { userId } }),
    database.oauthRefreshToken.deleteMany({ where: { userId } }),
    database.oauthConsentV2.deleteMany({ where: { userId } }),
    database.oauthAccessToken.deleteMany({ where: { userId } }),
    database.oauthConsent.deleteMany({ where: { userId } }),
  ]);
  return true;
}

/** better-auth `hooks.after` step: revoke MCP OAuth grants after `/admin/ban-user`. */
export async function revokeMcpOAuthAfterBan(ctx: {
  path: string;
  body?: unknown;
}): Promise<void> {
  if (ctx.path !== '/admin/ban-user') return;
  const body = ctx.body;
  if (typeof body !== 'object' || body === null) return;
  const userId = (body as { userId?: unknown }).userId;
  if (typeof userId !== 'string' || userId.length === 0) return;
  await revokeMcpOAuthGrantsOfBannedUser({ userId });
}

import { db } from '@db';
import { Logger } from '@nestjs/common';
import { APIError, getSessionFromCtx } from 'better-auth/api';
import { permissionsGrant, resolveRolePermissions } from './app-access';

/**
 * Keeps the member roster and invitations behind `member:read` on
 * better-auth's `/organization/*` routes, which better-auth serves to any
 * member. `/api/auth/*` never reaches PermissionGuard, so the check is here.
 *
 * - `list-members`, `list-invitations`, and `get-active-member-role` asked
 *   about another user are refused with a bare 403.
 * - `get-full-organization` still answers, because `useActiveOrganization`
 *   reads the organization itself, but without other members or invitations.
 */

const logger = new Logger('OrganizationRosterGuard');

type AuthEndpointContext = Parameters<typeof getSessionFromCtx>[0];

const ROSTER_PATHS: ReadonlySet<string> = new Set([
  '/organization/list-members',
  '/organization/list-invitations',
]);

const ACTIVE_MEMBER_ROLE_PATH = '/organization/get-active-member-role';
const FULL_ORGANIZATION_PATH = '/organization/get-full-organization';

const SLUG_PATHS: ReadonlySet<string> = new Set([
  '/organization/list-members',
  ACTIVE_MEMBER_ROLE_PATH,
]);

function readString({
  source,
  key,
}: {
  source: unknown;
  key: string;
}): string | null {
  if (typeof source !== 'object' || source === null) return null;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The one organization better-auth answers for: the `organizationSlug` query
 * (on the routes that accept one), else the `organizationId` query, else the
 * session's active organization. An unknown slug can never match a membership.
 */
async function resolveTargetOrganizationId({
  ctx,
  activeOrganizationId,
}: {
  ctx: AuthEndpointContext;
  activeOrganizationId: string | null;
}): Promise<string | null> {
  const slug = SLUG_PATHS.has(ctx.path)
    ? readString({ source: ctx.query, key: 'organizationSlug' })
    : null;
  if (slug) {
    const organization = await db.organization.findFirst({
      where: { slug },
      select: { id: true },
    });
    return organization?.id ?? `slug:${slug}`;
  }
  return (
    readString({ source: ctx.query, key: 'organizationId' }) ??
    activeOrganizationId
  );
}

/** Whether the user's active membership grants `member:read` in every org. */
async function canReadMembersInAll({
  userId,
  organizationIds,
}: {
  userId: string;
  organizationIds: string[];
}): Promise<boolean> {
  const memberships = await db.member.findMany({
    where: {
      userId,
      organizationId: { in: organizationIds },
      deactivated: false,
      isActive: true,
    },
    select: { organizationId: true, role: true },
  });

  for (const organizationId of organizationIds) {
    const membership = memberships.find(
      (row) => row.organizationId === organizationId,
    );
    if (!membership) return false;
    const roles = membership.role
      .split(',')
      .map((role) => role.trim())
      .filter(Boolean);
    const permissions = await resolveRolePermissions(organizationId, roles);
    if (!permissionsGrant(permissions, 'member', 'read')) return false;
  }
  return true;
}

export async function assertMemberReadForRosterRoute(
  ctx: AuthEndpointContext,
): Promise<void> {
  const path = ctx.path;
  if (!ROSTER_PATHS.has(path) && path !== ACTIVE_MEMBER_ROLE_PATH) return;

  const sessionResult = await getSessionFromCtx(ctx);
  const userId = sessionResult?.user?.id;
  if (!userId) {
    throw new APIError('UNAUTHORIZED', {
      message: 'Unauthorized',
      code: 'UNAUTHORIZED',
    });
  }
  if (path === ACTIVE_MEMBER_ROLE_PATH) {
    // Without `userId`, or with their own, it answers with the caller's role.
    const requested = readString({ source: ctx.query, key: 'userId' });
    if (!requested || requested === userId) return;
  }

  const organizationId = await resolveTargetOrganizationId({
    ctx,
    activeOrganizationId: readString({
      source: sessionResult.session,
      key: 'activeOrganizationId',
    }),
  });
  // better-auth refuses the request itself when it has no organization.
  if (!organizationId) return;

  if (
    await canReadMembersInAll({ userId, organizationIds: [organizationId] })
  ) {
    return;
  }

  logger.warn(
    `Refused user ${userId} on ${path}: no member:read in ${organizationId}`,
  );
  throw new APIError('FORBIDDEN', { message: 'Forbidden' });
}

/**
 * Run from the `after` hook: returns `get-full-organization`'s result with
 * only the caller's own member row and no invitations when the caller lacks
 * `member:read`, or null when there is nothing to change.
 */
export async function redactRosterFromFullOrganization(
  ctx: AuthEndpointContext,
): Promise<Record<string, unknown> | null> {
  if (ctx.path !== FULL_ORGANIZATION_PATH) return null;
  const returned: unknown =
    'returned' in ctx.context ? ctx.context.returned : undefined;
  if (typeof returned !== 'object' || returned === null) return null;
  const organization = returned as Record<string, unknown>;
  const organizationId = readString({ source: organization, key: 'id' });
  if (!organizationId) return null;

  const sessionResult = await getSessionFromCtx(ctx);
  const userId = sessionResult?.user?.id;
  if (
    userId &&
    (await canReadMembersInAll({ userId, organizationIds: [organizationId] }))
  ) {
    return null;
  }

  const members = Array.isArray(organization.members)
    ? organization.members
    : [];
  return {
    ...organization,
    members: members.filter(
      (member: unknown) =>
        !!userId && readString({ source: member, key: 'userId' }) === userId,
    ),
    invitations: [],
  };
}

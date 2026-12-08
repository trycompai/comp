import { isBuiltInRole, mergePermissions, resolveBuiltInPermissions } from '@/lib/permissions';
import type { Prisma } from '@db/server';
import { isRestrictedRole } from '@trycompai/auth';

type AuthorityClient = Pick<Prisma.TransactionClient, 'member' | 'organizationRole'>;

const MEMBER_WRITE_ACTIONS = ['create', 'read', 'update', 'delete'];

function parseRoles(roleString: string | null | undefined): string[] {
  return (roleString ?? '')
    .split(',')
    .map((role) => role.trim())
    .filter(Boolean);
}

function parsePermissions(raw: unknown): Record<string, string[]> {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, string[]>) : {};
}

/**
 * Whether the inviter could issue the same invitation through the People API
 * today (`POST /v1/people/invite`): the inviter must be an active member with
 * `member:create`; full member write access grants any role; partial access
 * grants employee/contractor and any existing custom role, never another
 * built-in role. Checked again at acceptance because the inviter may since
 * have been removed or demoted.
 */
export async function inviterMayGrantRoles({
  client,
  organizationId,
  inviterId,
  invitedRoles,
}: {
  client: AuthorityClient;
  organizationId: string;
  inviterId: string;
  invitedRoles: string | null;
}): Promise<boolean> {
  const inviter = await client.member.findFirst({
    where: { userId: inviterId, organizationId, deactivated: false, isActive: true },
    select: { role: true },
  });
  if (!inviter) return false;

  const roles = parseRoles(invitedRoles);
  if (roles.length === 0) return false;

  const { permissions, customRoleNames } = resolveBuiltInPermissions(inviter.role);
  const invitedCustomNames = roles.filter((role) => !isBuiltInRole(role));
  const customRoles = await client.organizationRole.findMany({
    where: { organizationId, name: { in: [...customRoleNames, ...invitedCustomNames] } },
    select: { name: true, permissions: true },
  });
  for (const role of customRoles) {
    if (customRoleNames.includes(role.name)) {
      mergePermissions(permissions, parsePermissions(role.permissions));
    }
  }

  const existingNames = new Set(customRoles.map((role) => role.name));
  if (!invitedCustomNames.every((name) => existingNames.has(name))) return false;

  if (!permissions.member?.includes('create')) return false;
  if (MEMBER_WRITE_ACTIONS.every((action) => permissions.member?.includes(action))) return true;

  return roles.every((role) => isRestrictedRole(role) || !isBuiltInRole(role));
}

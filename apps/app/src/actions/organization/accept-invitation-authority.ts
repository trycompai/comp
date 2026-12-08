import {
  isBuiltInRole,
  mergePermissions,
  resolveBuiltInPermissions,
  type UserPermissions,
} from '@/lib/permissions';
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

function isSubset({ granted, held }: { granted: Record<string, string[]>; held: UserPermissions }) {
  return Object.entries(granted).every(([resource, actions]) =>
    actions.every((action) => held[resource]?.includes(action)),
  );
}

/**
 * Whether the inviter may still grant every invited role, using the rules the
 * People API applies when the invitation is created: an active member with
 * full member write access grants anything but `owner`; otherwise only
 * employee/contractor and custom roles within the inviter's own permissions.
 * Checked again at acceptance because the inviter may since have been removed
 * or demoted.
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

  const inviterRoles = parseRoles(inviter.role);
  if (inviterRoles.includes('owner')) return true;
  if (roles.includes('owner')) return false;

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

  if (!permissions.member?.includes('create')) return false;
  if (MEMBER_WRITE_ACTIONS.every((action) => permissions.member?.includes(action))) return true;

  return roles.every((role) => {
    if (isRestrictedRole(role)) return true;
    if (!invitedCustomNames.includes(role)) return false;
    const custom = customRoles.find((candidate) => candidate.name === role);
    return !!custom && isSubset({ granted: parsePermissions(custom.permissions), held: permissions });
  });
}

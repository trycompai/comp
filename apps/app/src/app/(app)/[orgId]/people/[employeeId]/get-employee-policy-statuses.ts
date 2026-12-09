import { hasPermission } from '@/lib/permissions';
import { resolveUserPermissions } from '@/lib/permissions.server';
import { db } from '@db/server';
import type { EmployeePolicyStatus } from './components/EmployeePolicies';

/**
 * Policy sign-off status for one employee. Returns null when the viewer lacks
 * policy:read; otherwise only the identifier, name and signed state.
 */
export async function getEmployeePolicyStatuses({
  orgId,
  employeeId,
  viewerRole,
}: {
  orgId: string;
  employeeId: string;
  viewerRole: string | null | undefined;
}): Promise<EmployeePolicyStatus[] | null> {
  const permissions = await resolveUserPermissions(viewerRole, orgId);
  if (!hasPermission(permissions, 'policy', 'read')) return null;

  const policies = await db.policy.findMany({
    where: {
      organizationId: orgId,
      status: 'published',
      isRequiredToSign: true,
      isArchived: false,
    },
    select: { id: true, name: true, signedBy: true },
    orderBy: { name: 'asc' },
  });

  return policies.map((policy) => ({
    id: policy.id,
    name: policy.name,
    isSigned: policy.signedBy.includes(employeeId),
  }));
}

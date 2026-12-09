import 'server-only';

import { hasPermission } from '@/lib/permissions';
import { resolveUserPermissions } from '@/lib/permissions.server';
import { auth } from '@/utils/auth';
import { db } from '@db/server';
import { headers } from 'next/headers';

export type AiAccessResult =
  | { ok: true; userId: string; organizationId: string }
  | { ok: false; status: 401 | 403 };

/**
 * Authorize a caller of a model-backed route: a signed-in active member of
 * the active organization, which must be activated (platform admins bypass
 * activation, as in the org layout), holding the given permission.
 */
export async function authorizeAiRequest({
  resource,
  action,
}: {
  resource: string;
  action: string;
}): Promise<AiAccessResult> {
  const session = await auth.api.getSession({ headers: await headers() });
  const userId = session?.user?.id;
  if (!userId) return { ok: false, status: 401 };

  const organizationId = session.session?.activeOrganizationId;
  if (!organizationId) return { ok: false, status: 403 };

  const member = await db.member.findFirst({
    where: { userId, organizationId, deactivated: false, isActive: true },
    select: { role: true, organization: { select: { hasAccess: true } } },
  });
  if (!member) return { ok: false, status: 403 };

  const isPlatformAdmin = session.user.role === 'admin';
  if (!member.organization.hasAccess && !isPlatformAdmin) return { ok: false, status: 403 };

  const permissions = await resolveUserPermissions(member.role, organizationId);
  if (!hasPermission(permissions, resource, action)) return { ok: false, status: 403 };

  return { ok: true, userId, organizationId };
}

import { auth } from '@/app/lib/auth';
import { hasPortalAccess } from '@/utils/portal-access';
import { db } from '@db/server';
import { headers as getHeaders } from 'next/headers';
import { redirect } from 'next/navigation';

/**
 * Runs before any lookup of the URL organization, so a non-member gets the
 * same redirect whether the organization exists or has the form enabled.
 */
export async function requirePortalMember({ orgId }: { orgId: string }) {
  const session = await auth.api.getSession({ headers: await getHeaders() });
  if (!session?.user?.id) {
    redirect('/auth');
  }

  const member = await db.member.findFirst({
    where: { userId: session.user.id, organizationId: orgId, isActive: true, deactivated: false },
    select: { id: true, role: true },
  });
  if (!member) {
    redirect('/');
  }

  const canAccessPortal = await hasPortalAccess({ roleString: member.role, organizationId: orgId });
  if (!canAccessPortal) {
    redirect('/');
  }

  return { session, member };
}

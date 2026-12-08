import { db, Prisma } from '@db';

/**
 * Signs a removed or deactivated member out of one organization.
 *
 * A Session belongs to the user, not to an organization, so one org's removal
 * must not end sessions that serve other orgs: while the user is still an
 * active member elsewhere, only sessions whose active organization is this one
 * are deleted, and the device agent's session (shared by all their orgs)
 * stays. The sessions left behind cannot reach this org, because the auth
 * guards refuse a member who is not active in it.
 *
 * Only when this org was the user's last active membership is every session
 * deleted, so a genuine offboarding still ends access immediately. Call it
 * after this org's membership flags are written: two removals in different
 * orgs that both check before writing could each see the other membership as
 * active, and neither would revoke everything.
 *
 * Direct DB deletion is correct: the API server is the auth server, and
 * better-auth's own revokeUserSessions calls the same deleteSessions operation.
 */
export async function revokeMemberSessions({
  userId,
  organizationId,
}: {
  userId: string;
  organizationId: string;
}): Promise<void> {
  const activeElsewhere = await db.member.count({
    where: {
      userId,
      organizationId: { not: organizationId },
      deactivated: false,
      isActive: true,
    },
  });

  if (activeElsewhere > 0) {
    const notDeviceAgent: Prisma.SessionWhereInput = {
      deviceAgent: false,
      deviceAgentFor: { none: {} },
    };
    await db.session.deleteMany({
      where: {
        userId,
        activeOrganizationId: organizationId,
        ...notDeviceAgent,
      },
    });
    return;
  }

  await db.session.deleteMany({ where: { userId } });
}

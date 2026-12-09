import { NotFoundException } from '@nestjs/common';
import { db, type Prisma } from '@db';
import { emailEqualsInsensitive } from '../utils/email-match';

export const DECLINED_INVITATION_STATUS = 'rejected';

/**
 * Pending, unexpired invitations for `email`, except from organizations the
 * user already declined: a re-invite from such an organization must not route
 * the user to the invite page again. The emailed link still works.
 */
export function promptableInvitationWhere(
  email: string,
): Prisma.InvitationWhereInput {
  const emailFilter = emailEqualsInsensitive(email);
  return {
    email: emailFilter,
    status: 'pending',
    expiresAt: { gt: new Date() },
    organization: {
      invitations: {
        none: { email: emailFilter, status: DECLINED_INVITATION_STATUS },
      },
    },
  };
}

/**
 * Declines an invitation addressed to the caller, together with every other
 * pending invitation from the same organization to that address.
 */
export async function declineInvitation({
  invitationId,
  userId,
}: {
  invitationId: string;
  userId: string;
}): Promise<{ success: true }> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true },
  });
  const invitation =
    user?.emailVerified === true
      ? await db.invitation.findFirst({
          where: {
            id: invitationId,
            email: emailEqualsInsensitive(user.email),
            status: 'pending',
          },
          select: { organizationId: true },
        })
      : null;

  if (!user || !invitation) {
    throw new NotFoundException('Invitation not found or no longer pending.');
  }

  await db.invitation.updateMany({
    where: {
      organizationId: invitation.organizationId,
      email: emailEqualsInsensitive(user.email),
      status: 'pending',
    },
    data: { status: DECLINED_INVITATION_STATUS },
  });

  return { success: true };
}

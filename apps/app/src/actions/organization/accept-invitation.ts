'use server';

import { createTrainingVideoEntries } from '@/lib/db/employee';
import { mergeRoleStrings, normalizeRoleString } from '@/lib/permissions';
import { auth } from '@/utils/auth';
import { db } from '@db/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { headers } from 'next/headers';
import { z } from 'zod';
import { authActionClientWithoutOrg } from '../safe-action';
import type { ActionResponse } from '../types';
import { inviterMayGrantRoles } from './accept-invitation-authority';

type ClaimedInvitation = {
  organizationId: string;
  newMemberId: string | null;
};

/**
 * Claims the invitation and applies the membership change in ONE transaction.
 * The claim is conditional, so only a pending, unexpired invitation for this
 * email flips to accepted, and a concurrent revoke or second accept matches no
 * row. Any refusal after the claim (inviter no longer entitled, missing role)
 * throws and rolls the claim back.
 */
async function claimInvitationAndJoin({
  inviteCode,
  userId,
  invitedEmail,
}: {
  inviteCode: string;
  userId: string;
  invitedEmail: string;
}): Promise<ClaimedInvitation> {
  return db.$transaction(async (tx) => {
    const claim = await tx.invitation.updateMany({
      where: {
        id: inviteCode,
        status: 'pending',
        email: invitedEmail,
        expiresAt: { gt: new Date() },
      },
      data: { status: 'accepted' },
    });
    if (claim.count !== 1) {
      throw new Error('Invitation either used or expired');
    }

    const invitation = await tx.invitation.findUniqueOrThrow({
      where: { id: inviteCode },
      select: { organizationId: true, role: true, inviterId: true },
    });

    const entitled = await inviterMayGrantRoles({
      client: tx,
      organizationId: invitation.organizationId,
      inviterId: invitation.inviterId,
      invitedRoles: invitation.role,
    });
    if (!entitled) {
      throw new Error('Invitation is no longer valid');
    }

    const existingMembership = await tx.member.findFirst({
      where: { userId, organizationId: invitation.organizationId },
    });

    if (!existingMembership) {
      if (!invitation.role) {
        throw new Error('Invitation role is required');
      }
      const newMember = await tx.member.create({
        data: {
          userId,
          organizationId: invitation.organizationId,
          role: invitation.role,
          department: 'none',
        },
      });
      return { organizationId: invitation.organizationId, newMemberId: newMember.id };
    }

    // Same restoration rule as the People API: a removed member comes back
    // with only the invited roles, never the roles removal revoked.
    if (existingMembership.deactivated) {
      await tx.member.update({
        where: { id: existingMembership.id },
        data: {
          deactivated: false,
          isActive: true,
          role: normalizeRoleString(invitation.role),
        },
      });
      return { organizationId: invitation.organizationId, newMemberId: null };
    }

    // An active member gets the invited roles unioned in, so promoting e.g.
    // an employee to admin via an invite actually grants app access.
    const mergedRole = mergeRoleStrings(existingMembership.role, invitation.role);
    if (mergedRole !== normalizeRoleString(existingMembership.role)) {
      await tx.member.update({
        where: { id: existingMembership.id },
        data: { role: mergedRole },
      });
    }
    return { organizationId: invitation.organizationId, newMemberId: null };
  });
}

const completeInvitationSchema = z.object({
  inviteCode: z.string(),
});

export const completeInvitation = authActionClientWithoutOrg
  .metadata({
    name: 'complete-invitation',
    track: {
      event: 'complete_invitation',
      channel: 'organization',
    },
  })
  .inputSchema(completeInvitationSchema)
  .action(
    async ({
      parsedInput,
      ctx,
    }): Promise<
      ActionResponse<{
        accepted: boolean;
        organizationId: string;
      }>
    > => {
      const { inviteCode } = parsedInput;
      const user = ctx.user;

      if (!user || !user.email) {
        throw new Error('Unauthorized');
      }

      // Invitations are accepted from verified email addresses only.
      if (user.emailVerified !== true) {
        throw new Error('Verify your email address to accept this invitation');
      }

      try {
        const { organizationId, newMemberId } = await claimInvitationAndJoin({
          inviteCode,
          userId: user.id,
          invitedEmail: user.email,
        });

        if (newMemberId) {
          await createTrainingVideoEntries(newMemberId);
        }

        // After the commit: better-auth validates membership status when
        // setting the active organization, so it must see the reactivation.
        if (newMemberId || ctx.session.activeOrganizationId !== organizationId) {
          await auth.api.setActiveOrganization({
            headers: await headers(),
            body: { organizationId },
          });
        }

        revalidatePath(`/${organizationId}`);
        if (newMemberId) {
          revalidatePath(`/${organizationId}/settings/users`);
        }
        revalidateTag(`user_${user.id}`, 'max');

        return {
          success: true,
          data: { accepted: true, organizationId },
        };
      } catch (error) {
        console.error('Error accepting invitation:', error);
        throw new Error(error instanceof Error ? error.message : String(error));
      }
    },
  );

import { ForbiddenException } from '@nestjs/common';
import { db } from '@db';
import { emailEqualsInsensitive } from '../../utils/email-match';
import { authorizeRoleRestoration, type MemberActor } from './role-authorization';

const SHARED_ACCOUNT_ERROR =
  "This person's name is shared with other organizations, so it cannot be changed from here. They can change it themselves under Settings → User.";

/**
 * Whether the caller may rename this member, with the refusal message when
 * not, so the UI can disable the Name field instead of failing on save.
 */
export async function describeMemberNameChange(params: {
  organizationId: string;
  targetMember: {
    id: string;
    userId: string;
    role: string;
    isActive: boolean;
    deactivated: boolean;
  };
  actor?: MemberActor;
}): Promise<{ canRename: boolean; renameBlockedReason: string | null }> {
  try {
    await authorizeMemberNameChange(params);
    return { canRename: true, renameBlockedReason: null };
  } catch (error) {
    if (!(error instanceof ForbiddenException)) throw error;
    return { canRename: false, renameBlockedReason: error.message };
  }
}

/**
 * `name` lives on the global User row, so one organization may change it only
 * for an account used nowhere else, mirroring the login email rules. A member
 * may always rename themselves.
 */
export async function authorizeMemberNameChange({
  organizationId,
  targetMember,
  actor,
}: {
  organizationId: string;
  targetMember: {
    id: string;
    userId: string;
    role: string;
    isActive: boolean;
    deactivated: boolean;
  };
  actor?: MemberActor;
}): Promise<void> {
  if (actor?.userId && actor.userId === targetMember.userId) return;

  if (!targetMember.isActive || targetMember.deactivated) {
    throw new ForbiddenException(
      'The name of a removed or inactive member cannot be changed.',
    );
  }

  const user = await db.user.findUniqueOrThrow({
    where: { id: targetMember.userId },
    select: { email: true, role: true },
  });
  if (user.role === 'admin') {
    throw new ForbiddenException(SHARED_ACCOUNT_ERROR);
  }

  const [otherMemberships, otherInvitations] = await Promise.all([
    db.member.count({
      where: { userId: targetMember.userId, organizationId: { not: organizationId } },
    }),
    db.invitation.count({
      where: {
        email: emailEqualsInsensitive(user.email),
        organizationId: { not: organizationId },
        status: 'pending',
      },
    }),
  ]);
  if (otherMemberships > 0 || otherInvitations > 0) {
    throw new ForbiddenException(SHARED_ACCOUNT_ERROR);
  }

  // The caller must outrank the member: able to assign every role they hold.
  try {
    await authorizeRoleRestoration({ organizationId, targetMember, actor });
  } catch (error) {
    if (!(error instanceof ForbiddenException)) throw error;
    throw new ForbiddenException(
      "You cannot change this member's name because you cannot manage their roles.",
    );
  }
}

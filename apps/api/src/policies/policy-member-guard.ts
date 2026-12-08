import { BadRequestException } from '@nestjs/common';
import { db } from '@db';

export const policyMemberDisplaySelect = {
  id: true,
  userId: true,
  organizationId: true,
  user: { select: { id: true, name: true, email: true, image: true } },
} as const;

async function assertActiveOrgMember(params: {
  memberId: string;
  organizationId: string;
  label: string;
}) {
  const member = await db.member.findFirst({
    where: {
      id: params.memberId,
      organizationId: params.organizationId,
      deactivated: false,
    },
    select: { id: true },
  });
  if (!member) {
    throw new BadRequestException(
      `${params.label} is not an active member of this organization`,
    );
  }
}

/**
 * Rejects approverId/assigneeId values that do not name an active member of
 * the organization. Null and undefined (unassign / unchanged) pass, and so does
 * a value equal to the one already stored on the policy (`current`), so an
 * unrelated edit of a policy keeps working after its member was deactivated.
 */
export async function assertPolicyMembersInOrg(params: {
  organizationId: string;
  assigneeId?: string | null;
  approverId?: string | null;
  current?: { assigneeId: string | null; approverId: string | null };
}) {
  if (params.assigneeId && params.assigneeId !== params.current?.assigneeId) {
    await assertActiveOrgMember({
      memberId: params.assigneeId,
      organizationId: params.organizationId,
      label: 'Assignee',
    });
  }
  if (params.approverId && params.approverId !== params.current?.approverId) {
    await assertActiveOrgMember({
      memberId: params.approverId,
      organizationId: params.organizationId,
      label: 'Approver',
    });
  }
}

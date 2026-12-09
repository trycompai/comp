import { BadRequestException } from '@nestjs/common';
import { db } from '@db';
import { isMemberOrgParticipant } from '../utils/org-participation';

/** The only approver fields task responses expose. Never the full User row. */
export const TASK_APPROVER_SELECT = {
  id: true,
  userId: true,
  organizationId: true,
  role: true,
  deactivated: true,
  user: { select: { id: true, name: true, email: true, image: true } },
} as const;

/**
 * Resolve an approver the caller may assign: an active, non-platform-admin
 * member of the organization. Same rules as submitForReview.
 */
export async function getAssignableApprover({
  approverId,
  organizationId,
}: {
  approverId: string;
  organizationId: string;
}) {
  const approver = await db.member.findFirst({
    where: { id: approverId, organizationId, deactivated: false },
    include: { user: true },
  });
  if (!approver) {
    throw new BadRequestException('Approver not found or is deactivated');
  }
  if (!(await isMemberOrgParticipant(approver.user.role, organizationId))) {
    throw new BadRequestException('Cannot assign a platform admin as approver');
  }
  return approver;
}

/** Drop an approver that belongs to another organization (legacy rows). */
export function scopeTaskApprover<
  T extends { approver: { organizationId: string } | null },
>({ task, organizationId }: { task: T; organizationId: string }): T {
  if (!task.approver || task.approver.organizationId === organizationId) {
    return task;
  }
  return { ...task, approver: null };
}

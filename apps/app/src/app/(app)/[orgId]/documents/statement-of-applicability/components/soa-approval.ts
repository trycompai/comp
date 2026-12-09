/**
 * Approve/Decline on a pending SOA is allowed only for the assigned approver,
 * and only while that member holds an exact owner or admin role token — the
 * same rule the API enforces.
 */
export function resolveSoaApprovalState({
  isPendingApproval,
  approverId,
  currentMemberId,
  currentMemberIsOwnerOrAdmin,
  ownerAdminMemberIds,
}: {
  isPendingApproval: boolean;
  approverId: string | null | undefined;
  currentMemberId: string | null | undefined;
  currentMemberIsOwnerOrAdmin: boolean;
  ownerAdminMemberIds: string[];
}): { canCurrentUserApprove: boolean; isApproverIneligible: boolean } {
  if (!isPendingApproval || !approverId) {
    return { canCurrentUserApprove: false, isApproverIneligible: false };
  }
  return {
    canCurrentUserApprove: approverId === currentMemberId && currentMemberIsOwnerOrAdmin,
    isApproverIneligible: !ownerAdminMemberIds.includes(approverId),
  };
}

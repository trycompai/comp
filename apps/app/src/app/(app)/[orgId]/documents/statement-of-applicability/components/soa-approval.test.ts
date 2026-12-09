import { describe, expect, it } from 'vitest';
import { resolveSoaApprovalState } from './soa-approval';

const base = {
  isPendingApproval: true,
  approverId: 'mem_1',
  currentMemberId: 'mem_1',
  currentMemberIsOwnerOrAdmin: true,
  ownerAdminMemberIds: ['mem_1'],
};

describe('resolveSoaApprovalState', () => {
  it('lets an owner/admin assigned approver approve', () => {
    expect(resolveSoaApprovalState(base)).toEqual({
      canCurrentUserApprove: true,
      isApproverIneligible: false,
    });
  });

  it('hides Approve/Decline for an assigned approver with a custom role only', () => {
    expect(
      resolveSoaApprovalState({
        ...base,
        currentMemberIsOwnerOrAdmin: false,
        ownerAdminMemberIds: [],
      }),
    ).toEqual({ canCurrentUserApprove: false, isApproverIneligible: true });
  });

  it('flags an ineligible approver for other viewers', () => {
    expect(
      resolveSoaApprovalState({ ...base, currentMemberId: 'mem_2', ownerAdminMemberIds: ['mem_2'] }),
    ).toEqual({ canCurrentUserApprove: false, isApproverIneligible: true });
  });

  it('does nothing when the document is not pending', () => {
    expect(resolveSoaApprovalState({ ...base, isPendingApproval: false })).toEqual({
      canCurrentUserApprove: false,
      isApproverIneligible: false,
    });
  });
});

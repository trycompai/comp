import { NotFoundException } from '@nestjs/common';

const mockUserFindUnique = jest.fn();
const mockInvitationFindFirst = jest.fn();
const mockInvitationUpdateMany = jest.fn();

jest.mock('@db', () => ({
  db: {
    user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) },
    invitation: {
      findFirst: (...a: unknown[]) => mockInvitationFindFirst(...a),
      updateMany: (...a: unknown[]) => mockInvitationUpdateMany(...a),
    },
  },
}));

import {
  declineInvitation,
  promptableInvitationWhere,
} from './invitation-decline';

const emailFilter = { equals: 'jane@example.com', mode: 'insensitive' };

describe('declineInvitation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUserFindUnique.mockResolvedValue({
      email: 'jane@example.com',
      emailVerified: true,
    });
    mockInvitationFindFirst.mockResolvedValue({ organizationId: 'org_a' });
    mockInvitationUpdateMany.mockResolvedValue({ count: 2 });
  });

  it("declines every pending invitation from that organization to the caller's address", async () => {
    await expect(
      declineInvitation({ invitationId: 'inv_1', userId: 'usr_1' }),
    ).resolves.toEqual({ success: true });

    expect(mockInvitationFindFirst).toHaveBeenCalledWith({
      where: { id: 'inv_1', email: emailFilter, status: 'pending' },
      select: { organizationId: true },
    });
    expect(mockInvitationUpdateMany).toHaveBeenCalledWith({
      where: { organizationId: 'org_a', email: emailFilter, status: 'pending' },
      data: { status: 'rejected' },
    });
  });

  it('refuses an invitation addressed to someone else', async () => {
    mockInvitationFindFirst.mockResolvedValue(null);

    await expect(
      declineInvitation({ invitationId: 'inv_other', userId: 'usr_1' }),
    ).rejects.toThrow(NotFoundException);
    expect(mockInvitationUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses an unverified address', async () => {
    mockUserFindUnique.mockResolvedValue({
      email: 'jane@example.com',
      emailVerified: false,
    });

    await expect(
      declineInvitation({ invitationId: 'inv_1', userId: 'usr_1' }),
    ).rejects.toThrow(NotFoundException);
    expect(mockInvitationUpdateMany).not.toHaveBeenCalled();
  });
});

describe('promptableInvitationWhere', () => {
  it('skips expired invitations and organizations the user declined', () => {
    const where = promptableInvitationWhere('jane@example.com');

    expect(where).toEqual({
      email: emailFilter,
      status: 'pending',
      expiresAt: { gt: expect.any(Date) },
      organization: {
        invitations: { none: { email: emailFilter, status: 'rejected' } },
      },
    });
  });
});

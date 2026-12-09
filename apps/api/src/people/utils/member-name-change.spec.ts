import { ForbiddenException } from '@nestjs/common';

jest.mock('@db', () => ({
  db: {
    user: { findUniqueOrThrow: jest.fn() },
    member: { count: jest.fn() },
    invitation: { count: jest.fn() },
  },
}));

jest.mock('./role-authorization', () => ({
  authorizeRoleRestoration: jest.fn(),
}));

import { db } from '@db';
import { authorizeMemberNameChange } from './member-name-change';
import { authorizeRoleRestoration } from './role-authorization';

const mockUser = db.user.findUniqueOrThrow as jest.Mock;
const mockMemberCount = db.member.count as jest.Mock;
const mockInvitationCount = db.invitation.count as jest.Mock;
const mockRestoration = authorizeRoleRestoration as jest.Mock;

const activeMember = {
  id: 'mem_1',
  userId: 'usr_target',
  role: 'employee',
  isActive: true,
  deactivated: false,
};
const admin = { userId: 'usr_admin', roles: ['admin'] };

function rename(
  overrides: Partial<typeof activeMember> = {},
  actor: { userId?: string; isApiKey?: boolean } = admin,
) {
  return authorizeMemberNameChange({
    organizationId: 'org_a',
    targetMember: { ...activeMember, ...overrides },
    actor,
  });
}

describe('authorizeMemberNameChange', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUser.mockResolvedValue({ email: 'target@example.com', role: 'user' });
    mockMemberCount.mockResolvedValue(0);
    mockInvitationCount.mockResolvedValue(0);
    mockRestoration.mockResolvedValue(undefined);
  });

  it('allows renaming an active member used only in this organization', async () => {
    await expect(rename()).resolves.toBeUndefined();
    expect(mockMemberCount).toHaveBeenCalledWith({
      where: { userId: 'usr_target', organizationId: { not: 'org_a' } },
    });
  });

  it('refuses when the user belongs to another organization', async () => {
    mockMemberCount.mockResolvedValue(1);
    await expect(rename()).rejects.toThrow(ForbiddenException);
  });

  it('refuses when another organization has a pending invitation for the user', async () => {
    mockInvitationCount.mockResolvedValue(1);
    await expect(rename()).rejects.toThrow(ForbiddenException);
  });

  it('refuses for removed and inactive member rows', async () => {
    await expect(rename({ deactivated: true })).rejects.toThrow(ForbiddenException);
    await expect(rename({ isActive: false })).rejects.toThrow(ForbiddenException);
    expect(mockUser).not.toHaveBeenCalled();
  });

  it('refuses for platform admins', async () => {
    mockUser.mockResolvedValue({ email: 'staff@example.com', role: 'admin' });
    await expect(rename()).rejects.toThrow(ForbiddenException);
  });

  it('refuses when the caller does not outrank the member (API keys too)', async () => {
    mockRestoration.mockRejectedValue(new ForbiddenException('nope'));
    await expect(rename({}, { isApiKey: true })).rejects.toThrow(
      /cannot manage their roles/,
    );
  });

  it('lets members rename themselves', async () => {
    await expect(
      rename({ deactivated: true }, { userId: 'usr_target' }),
    ).resolves.toBeUndefined();
  });
});

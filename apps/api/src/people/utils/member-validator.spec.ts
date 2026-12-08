import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MemberValidator } from './member-validator';

jest.mock('@db', () => ({
  db: {
    member: {
      findFirst: jest.fn(),
    },
    user: {
      findMany: jest.fn(),
    },
  },
}));

import { db } from '@db';

const mockedDb = db as jest.Mocked<typeof db>;

describe('MemberValidator.validateMemberExists — deactivated members', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // Regression for "Unable to reactivate user": reactivation flows through the
  // member-update path, which calls validateMemberExists first. A member
  // deactivated via offboarding (deactivated:true) must still be found here, or
  // the update 404s before it can clear the flag.
  it('finds a deactivated member (does not filter deactivated:false)', async () => {
    const deactivatedMember = {
      id: 'mem_1',
      userId: 'usr_1',
      role: 'employee',
      deactivated: true,
      organizationId: 'org_1',
    };

    // Emulate Prisma: a query restricting deactivated:false cannot match a
    // member whose deactivated is true.
    (mockedDb.member.findFirst as jest.Mock).mockImplementation(
      ({ where }: { where: Record<string, unknown> }) => {
        if (
          where.id !== deactivatedMember.id ||
          where.organizationId !== deactivatedMember.organizationId
        ) {
          return Promise.resolve(null);
        }
        if (where.deactivated === false && deactivatedMember.deactivated) {
          return Promise.resolve(null);
        }
        return Promise.resolve({
          id: deactivatedMember.id,
          userId: deactivatedMember.userId,
          role: deactivatedMember.role,
        });
      },
    );

    await expect(
      MemberValidator.validateMemberExists('mem_1', 'org_1'),
    ).resolves.toEqual({ id: 'mem_1', userId: 'usr_1', role: 'employee' });
  });

  it('throws NotFoundException when the member is not in the organization', async () => {
    (mockedDb.member.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(
      MemberValidator.validateMemberExists('mem_x', 'org_1'),
    ).rejects.toThrow(NotFoundException);
  });

  it('scopes the lookup to the organization', async () => {
    (mockedDb.member.findFirst as jest.Mock).mockResolvedValue({
      id: 'mem_1',
      userId: 'usr_1',
      role: 'employee',
    });

    await MemberValidator.validateMemberExists('mem_1', 'org_1');

    const call = (mockedDb.member.findFirst as jest.Mock).mock.calls[0][0];
    expect(call.where.id).toBe('mem_1');
    expect(call.where.organizationId).toBe('org_1');
  });
});

describe('MemberValidator — membership in another organization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('counts only active memberships elsewhere of users with no row here', async () => {
    (mockedDb.member.findFirst as jest.Mock).mockResolvedValue({ id: 'm' });

    await expect(
      MemberValidator.belongsToOtherOrganization('usr_1', 'org_1'),
    ).resolves.toBe(true);
    expect(mockedDb.member.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'usr_1',
        organizationId: { not: 'org_1' },
        isActive: true,
        deactivated: false,
        user: { members: { none: { organizationId: 'org_1' } } },
      },
      select: { id: true },
    });
  });

  it('refuses a user active in another organization', async () => {
    (mockedDb.member.findFirst as jest.Mock).mockResolvedValue({ id: 'm' });

    await expect(
      MemberValidator.validateUserNotInOtherOrganization('usr_1', 'org_1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('accepts a user with no active membership elsewhere', async () => {
    (mockedDb.member.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(
      MemberValidator.validateUserNotInOtherOrganization('usr_1', 'org_1'),
    ).resolves.toBeUndefined();
  });

  it('matches invitees by email case-insensitively', async () => {
    (mockedDb.user.findMany as jest.Mock).mockResolvedValue([
      { id: 'usr_a', email: 'a@x.com' },
    ]);
    (mockedDb.member.findFirst as jest.Mock).mockResolvedValue({ id: 'm' });

    await expect(
      MemberValidator.emailBelongsToOtherOrganization('A@x.com', 'org_1'),
    ).resolves.toBe(true);
    expect(mockedDb.member.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'usr_a',
        organizationId: { not: 'org_1' },
        isActive: true,
        deactivated: false,
        user: { members: { none: { organizationId: 'org_1' } } },
      },
      select: { id: true },
    });
  });

  it.each([
    ['_', 'j_smith@acme.com', 'jxsmith@acme.com'],
    ['%', 'a%@acme.com', 'abc@acme.com'],
  ])(
    'treats %s in the invitee email literally, not as a wildcard',
    async (_char, email, lookalike) => {
      (mockedDb.user.findMany as jest.Mock).mockResolvedValue([
        { id: 'usr_lookalike', email: lookalike },
      ]);
      (mockedDb.member.findFirst as jest.Mock).mockResolvedValue({ id: 'm' });

      await expect(
        MemberValidator.emailBelongsToOtherOrganization(email, 'org_1'),
      ).resolves.toBe(false);
      expect(mockedDb.member.findFirst).not.toHaveBeenCalled();
    },
  );
});

import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { PeopleService } from './people.service';
import { FleetService } from '../lib/fleet.service';
import { TimelinesService } from '../timelines/timelines.service';
import { MemberValidator } from './utils/member-validator';
import { MemberQueries } from './utils/member-queries';

jest.mock('@db', () => ({
  Prisma: { PrismaClientKnownRequestError: class extends Error {} },
  db: {
    member: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    task: { findMany: jest.fn(), updateMany: jest.fn() },
    policy: { findMany: jest.fn(), updateMany: jest.fn() },
    risk: { findMany: jest.fn(), updateMany: jest.fn() },
    vendor: { findMany: jest.fn(), updateMany: jest.fn() },
    session: { deleteMany: jest.fn() },
    organization: { findUnique: jest.fn() },
    organizationChart: { findUnique: jest.fn(), update: jest.fn() },
    user: { findUnique: jest.fn(), update: jest.fn() },
  },
  BackgroundCheckStatus: {
    pending: 'pending',
    in_progress: 'in_progress',
    completed: 'completed',
    completed_with_flags: 'completed_with_flags',
    cancelled: 'cancelled',
  },
  FindingType: { soc2: 'soc2', iso27001: 'iso27001' },
  FindingStatus: { open: 'open', closed: 'closed' },
  PhaseCompletionType: { manual: 'manual', auto: 'auto' },
  TimelinePhaseStatus: { pending: 'pending', completed: 'completed' },
  TimelineStatus: { draft: 'draft', active: 'active' },
  Departments: { it: 'it', none: 'none' },
}));
jest.mock('@trycompai/auth', () => ({
  isRestrictedRole: (role: string) => ['employee', 'contractor'].includes(role),
  BUILT_IN_ROLE_PERMISSIONS: {},
}));
jest.mock('@trycompai/email', () => ({
  isUserUnsubscribed: jest.fn().mockResolvedValue(false),
}));
jest.mock('../email/trigger-email', () => ({ triggerEmail: jest.fn() }));
jest.mock('../frameworks/frameworks-timeline.helper', () => ({
  checkAutoCompletePhases: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./utils/member-validator');
jest.mock('./utils/member-queries');
jest.mock('./utils/login-email-change');
jest.mock('./utils/cancel-removed-member-invitations');

import { db } from '@db';
import { validateLoginEmailChange } from './utils/login-email-change';
import { cancelRemovedMemberInvitations } from './utils/cancel-removed-member-invitations';

const cancel = cancelRemovedMemberInvitations as jest.Mock;
const identity = {
  organizationId: 'org_123',
  userId: 'usr_leaver',
  email: 'leaver@test.com',
};

describe('PeopleService: removing a member cancels their invitations', () => {
  let service: PeopleService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PeopleService,
        { provide: FleetService, useValue: { removeHostsByLabel: jest.fn() } },
        { provide: TimelinesService, useValue: {} },
      ],
    }).compile();
    service = module.get(PeopleService);
    jest.clearAllMocks();
    cancel.mockResolvedValue(0);
    (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
      undefined,
    );
  });

  describe('deleteById', () => {
    beforeEach(() => {
      for (const table of [db.task, db.policy, db.risk, db.vendor]) {
        (table.findMany as jest.Mock).mockResolvedValue([]);
        (table.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
      }
      (db.member.update as jest.Mock).mockResolvedValue({});
      (db.session.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
      (db.organizationChart.findUnique as jest.Mock).mockResolvedValue(null);
      (db.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Org',
      });
      (db.member.findFirst as jest.Mock).mockResolvedValue({
        id: 'mem_leaver',
        userId: 'usr_leaver',
        role: 'employee',
        fleetDmLabelId: null,
        offboardDate: null,
        user: {
          id: 'usr_leaver',
          name: 'Leaver',
          email: 'leaver@test.com',
          role: 'user',
        },
      });
    });

    it('cancels them before any write of the removal, and again after the flag write', async () => {
      await service.deleteById('mem_leaver', 'org_123', 'usr_actor');

      expect(cancel).toHaveBeenCalledTimes(2);
      for (const call of cancel.mock.calls) expect(call).toEqual([identity]);
      const [firstPass, secondPass] = cancel.mock.invocationCallOrder;
      const flagWrite = (db.member.update as jest.Mock).mock
        .invocationCallOrder[0];
      const firstClear = (db.task.updateMany as jest.Mock).mock
        .invocationCallOrder[0];
      expect(firstPass).toBeLessThan(firstClear);
      expect(secondPass).toBeGreaterThan(flagWrite);
    });

    it('fails without changing anything when the invitations cannot be canceled', async () => {
      cancel.mockRejectedValue(new Error('connection reset'));

      await expect(
        service.deleteById('mem_leaver', 'org_123', 'usr_actor'),
      ).rejects.toThrow('connection reset');
      expect(db.task.updateMany).not.toHaveBeenCalled();
      expect(db.member.update).not.toHaveBeenCalled();
    });
  });

  describe('updateById', () => {
    const activeMember = {
      id: 'mem_leaver',
      userId: 'usr_leaver',
      role: 'employee',
      isActive: true,
      deactivated: false,
    };

    beforeEach(() => {
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
        activeMember,
      );
      (db.user.findUnique as jest.Mock).mockResolvedValue({
        email: 'leaver@test.com',
      });
      (MemberQueries.updateMember as jest.Mock).mockResolvedValue({
        id: 'mem_leaver',
        user: { name: 'Leaver' },
      });
    });

    it('cancels them before and again after the flag write when set Inactive', async () => {
      await service.updateById('mem_leaver', 'org_123', { isActive: false });

      expect(cancel).toHaveBeenCalledTimes(2);
      for (const call of cancel.mock.calls) expect(call).toEqual([identity]);
      const flagWrite = (MemberQueries.updateMember as jest.Mock).mock
        .invocationCallOrder[0];
      const [firstPass, secondPass] = cancel.mock.invocationCallOrder;
      expect(firstPass).toBeLessThan(flagWrite);
      expect(secondPass).toBeGreaterThan(flagWrite);
    });

    it('also cancels the ones sent to the new address when the email changes in the same request', async () => {
      (validateLoginEmailChange as jest.Mock).mockResolvedValue({
        oldEmail: 'leaver@test.com',
        newEmail: 'new@test.com',
      });

      await service.updateById('mem_leaver', 'org_123', {
        isActive: false,
        email: 'new@test.com',
      });

      expect(cancel.mock.calls.map(([args]) => args.email)).toEqual([
        'leaver@test.com',
        'new@test.com',
        'leaver@test.com',
        'new@test.com',
      ]);
    });

    it('leaves invitations alone when the member is already Inactive', async () => {
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue({
        ...activeMember,
        isActive: false,
      });

      await service.updateById('mem_leaver', 'org_123', {
        isActive: false,
        jobTitle: 'Analyst',
      });

      expect(cancel).not.toHaveBeenCalled();
    });

    it('leaves them alone on an update that is not a removal', async () => {
      await service.updateById('mem_leaver', 'org_123', { jobTitle: 'CTO' });

      expect(cancel).not.toHaveBeenCalled();
    });

    it('refuses to deactivate and reassign userId in the same request', async () => {
      await expect(
        service.updateById('mem_leaver', 'org_123', {
          isActive: false,
          userId: 'usr_other',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(cancel).not.toHaveBeenCalled();
      expect(MemberQueries.updateMember).not.toHaveBeenCalled();
    });

    it('fails without writing the flag when they cannot be canceled', async () => {
      cancel.mockRejectedValue(new Error('connection reset'));

      await expect(
        service.updateById('mem_leaver', 'org_123', { isActive: false }),
      ).rejects.toThrow('connection reset');
      expect(MemberQueries.updateMember).not.toHaveBeenCalled();
    });
  });
});

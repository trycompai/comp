import { Test, TestingModule } from '@nestjs/testing';
import { PeopleInviteService } from './people-invite.service';
import { TimelinesService } from '../timelines/timelines.service';

jest.mock('@db', () => ({
  BackgroundCheckStatus: {
    invited: 'invited',
    in_progress: 'in_progress',
    in_review: 'in_review',
    completed: 'completed',
    completed_with_flags: 'completed_with_flags',
    failed: 'failed',
    cancelled: 'cancelled',
  },
  db: {
    organization: {
      findUnique: jest.fn(),
    },
    user: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    member: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    invitation: {
      create: jest.fn(),
    },
    employeeTrainingVideoCompletion: {
      createMany: jest.fn(),
    },
    frameworkInstance: {
      findFirst: jest.fn(),
    },
    organizationRole: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  },
}));

jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: {
      organization: ['read', 'update', 'delete'],
      member: ['create', 'read', 'update', 'delete'],
      app: ['read'],
    },
    admin: {
      organization: ['read', 'update'],
      member: ['create', 'read', 'update', 'delete'],
      app: ['read'],
    },
    auditor: {
      member: ['create', 'read'],
      app: ['read'],
    },
    employee: {
      policy: ['read'],
      portal: ['read', 'update'],
    },
    contractor: {
      policy: ['read'],
      portal: ['read', 'update'],
    },
  },
  BUILT_IN_ROLE_OBLIGATIONS: {
    owner: { compliance: true },
    admin: {},
    auditor: {},
    employee: { compliance: true },
    contractor: { compliance: true },
  },
  isRestrictedRole: (role: string) =>
    role === 'employee' || role === 'contractor',
  parseRoleObligations: (value: unknown) => {
    try {
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  },
  parseRolePermissions: (value: unknown) => {
    try {
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  },
}));

jest.mock('../email/trigger-email', () => ({
  triggerEmail: jest.fn().mockResolvedValue({ id: 'trigger_123' }),
}));

jest.mock('../frameworks/frameworks-timeline.helper', () => ({
  checkAutoCompletePhases: jest.fn().mockResolvedValue(undefined),
}));

const mockInviteEmail = jest.fn().mockReturnValue('mocked-app-element');
jest.mock('../email/templates/invite-member', () => ({
  InviteEmail: (...args: unknown[]) => mockInviteEmail(...args),
}));

const mockInvitePortalEmail = jest
  .fn()
  .mockReturnValue('mocked-portal-element');
jest.mock('@trycompai/email', () => ({
  InvitePortalEmail: (...args: unknown[]) => mockInvitePortalEmail(...args),
}));

jest.mock('./utils/cancel-removed-member-invitations');

import { db } from '@db';
import { triggerEmail } from '../email/trigger-email';
import { supersedePendingInvitations } from './utils/cancel-removed-member-invitations';

const mockDb = db as jest.Mocked<typeof db>;
const mockTriggerEmail = triggerEmail as jest.Mock;

describe('PeopleInviteService', () => {
  let service: PeopleInviteService;

  const mockTimelinesService = {};

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PeopleInviteService,
        { provide: TimelinesService, useValue: mockTimelinesService },
      ],
    }).compile();

    service = module.get<PeopleInviteService>(PeopleInviteService);
    jest.clearAllMocks();
    (mockDb.user.findMany as jest.Mock).mockResolvedValue([]);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('inviteMembers', () => {
    const baseParams = {
      organizationId: 'org_123',
      callerUserId: 'user_caller',
      callerRole: 'admin,owner',
    };

    it('should return error for employee caller trying to invite', async () => {
      const results = await service.inviteMembers({
        ...baseParams,
        callerRole: 'employee',
        invites: [{ email: 'test@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(false);
    });

    it('should restrict auditors from assigning privileged roles', async () => {
      const results = await service.inviteMembers({
        ...baseParams,
        callerRole: 'auditor',
        invites: [{ email: 'test@example.com', roles: ['admin'] }],
      });

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('privileged roles');
    });

    it('allows an API key with full member CRUD scopes to assign admin (resolves an owner as inviter)', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      // Owner fallback lookup for inviterId (API keys have no caller user)
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue({
        userId: 'owner_user',
      });
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.invitation.create as jest.Mock).mockResolvedValue({ id: 'inv_1' });

      const results = await service.inviteMembers({
        ...baseParams,
        callerUserId: '', // API-key auth has no caller user
        callerRole: '', // API keys carry no member role
        isApiKey: true,
        apiKeyScopes: [
          'member:create',
          'member:read',
          'member:update',
          'member:delete',
        ],
        invites: [{ email: 'admin@example.com', roles: ['admin', 'employee'] }],
      });

      expect(results[0].success).toBe(true);
      expect(results[0].error).toBeUndefined();
      // The invitation was attributed to the resolved owner
      expect(mockDb.invitation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ inviterId: 'owner_user' }),
        }),
      );
    });

    it('restricts an API key scoped to only member:create from assigning admin', async () => {
      const results = await service.inviteMembers({
        ...baseParams,
        callerUserId: '',
        callerRole: '',
        isApiKey: true,
        apiKeyScopes: ['member:create'],
        invites: [{ email: 'admin@example.com', roles: ['admin'] }],
      });

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('privileged roles');
      // Role check fails before any inviter resolution
      expect(mockDb.invitation.create).not.toHaveBeenCalled();
    });

    it('allows a legacy API key (empty scopes = full access) to assign admin', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue({
        userId: 'owner_user',
      });
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.invitation.create as jest.Mock).mockResolvedValue({ id: 'inv_2' });

      const results = await service.inviteMembers({
        ...baseParams,
        callerUserId: '',
        callerRole: '',
        isApiKey: true,
        apiKeyScopes: [],
        invites: [{ email: 'admin@example.com', roles: ['admin'] }],
      });

      expect(results[0].success).toBe(true);
    });

    it('fails clearly when an API key invite has no owner/admin to attribute as inviter', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      // No owner or admin found
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);

      const results = await service.inviteMembers({
        ...baseParams,
        callerUserId: '',
        callerRole: '',
        isApiKey: true,
        apiKeyScopes: ['member:create', 'member:read', 'member:update', 'member:delete'],
        invites: [{ email: 'admin@example.com', roles: ['admin'] }],
      });

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('inviter');
    });

    it('should allow auditors to invite restricted roles', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.user.create as jest.Mock).mockResolvedValue({
        id: 'usr_emp',
        email: 'emp@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'mem_emp',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({ count: 5 });

      const results = await service.inviteMembers({
        ...baseParams,
        callerRole: 'auditor',
        invites: [{ email: 'emp@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
    });

    it('should add employee without invitation for employee/contractor roles', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.user.create as jest.Mock).mockResolvedValue({
        id: 'user_new',
        email: 'emp@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'member_new',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({
        count: 5,
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'emp@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
      // No portal invite was requested (sendPortalEmail omitted = false), so no
      // email is sent and emailSent is not surfaced (the UI only warns on an
      // actual send failure, never on an intentional skip).
      expect(mockTriggerEmail).not.toHaveBeenCalled();
      expect(results[0].emailSent).toBeUndefined();
      expect(mockDb.member.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            role: 'employee',
            organizationId: 'org_123',
          }),
        }),
      );
    });

    it('invites an employee who is active in another organization instead of adding them', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_elsewhere',
        email: 'emp@example.com',
        emailVerified: true,
      });
      (mockDb.user.findMany as jest.Mock).mockResolvedValue([
        { id: 'user_elsewhere', email: 'emp@example.com' },
      ]);
      (mockDb.member.findFirst as jest.Mock).mockImplementation(
        async ({ where }: { where: { organizationId?: unknown } }) =>
          typeof where.organizationId === 'object'
            ? { id: 'member_other_org' }
            : null,
      );
      (mockDb.invitation.create as jest.Mock).mockResolvedValue({ id: 'inv_1' });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'emp@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.member.create).not.toHaveBeenCalled();
      expect(mockDb.member.update).not.toHaveBeenCalled();
      expect(mockDb.invitation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: 'emp@example.com',
            organizationId: 'org_123',
            role: 'employee',
          }),
        }),
      );
      expect(mockTriggerEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'emp@example.com' }),
      );
    });

    it('creates invited employees with a verified email so trusted SSO providers can link', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.user.create as jest.Mock).mockResolvedValue({
        id: 'user_new',
        email: 'emp@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'member_new',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({
        count: 5,
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'emp@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
      // An unverified local user makes better-auth refuse to link trusted
      // OAuth providers (account_not_linked), stranding invited employees at
      // the portal sign-in page, so new users must be created verified.
      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ emailVerified: true }),
      });
    });

    it('upgrades a legacy unverified user to verified when re-invited as an employee', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      // Legacy row: created before employees were created verified, and no
      // longer a member anywhere, so the one-time member backfill missed it.
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_legacy',
        email: 'emp@example.com',
        emailVerified: false,
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'member_new',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({ count: 5 });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'emp@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.user.update).toHaveBeenCalledWith({
        where: { id: 'user_legacy' },
        data: { emailVerified: true },
      });
    });

    it('does not touch an already-verified user when re-invited', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_verified',
        email: 'emp@example.com',
        emailVerified: true,
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'member_new',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({ count: 5 });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'emp@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.user.update).not.toHaveBeenCalled();
    });

    it('upgrades a legacy unverified user to verified when invited to an admin role', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_legacy',
        email: 'admin@example.com',
        emailVerified: false,
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.invitation.create as jest.Mock).mockResolvedValue({
        id: 'inv_new',
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'admin@example.com', roles: ['admin'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.invitation.create).toHaveBeenCalled();
      // The invitee signs in to accept; an unverified row would block linking
      // a Google/Microsoft sign-in to it (account_not_linked).
      expect(mockDb.user.update).toHaveBeenCalledWith({
        where: { id: 'user_legacy' },
        data: { emailVerified: true },
      });
    });

    it('should reactivate deactivated members', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_existing',
        email: 'emp@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue({
        id: 'member_existing',
        deactivated: true,
      });
      (mockDb.member.update as jest.Mock).mockResolvedValue({
        id: 'member_existing',
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'emp@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.member.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            deactivated: false,
            role: 'employee',
          }),
        }),
      );
    });

    // Regression (CS): promoting an EXISTING ACTIVE member must upgrade their
    // role in place. Previously an active member's role was left unchanged, so
    // adding admin to an existing employee never granted app access and the
    // user hit "Access Denied" after accepting.
    it('upgrades an existing active member in place when promoted (no invitation, no email)', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_existing',
        email: 'zub@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue({
        id: 'member_existing',
        role: 'employee',
        deactivated: false,
        isActive: true,
      });
      (mockDb.member.update as jest.Mock).mockResolvedValue({
        id: 'member_existing',
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'zub@example.com', roles: ['admin', 'employee'] }],
      });

      expect(results[0].success).toBe(true);
      // Role is unioned (sorted, de-duped) onto the existing membership.
      expect(mockDb.member.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'member_existing' },
          data: { role: 'admin,employee' },
        }),
      );
      // An already-active member is upgraded directly — no re-invitation, no email.
      expect(mockDb.invitation.create).not.toHaveBeenCalled();
      expect(mockTriggerEmail).not.toHaveBeenCalled();
    });

    it('does not rewrite an active member who already holds the invited roles', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_existing',
        email: 'a@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue({
        id: 'member_existing',
        role: 'admin,employee',
        deactivated: false,
        isActive: true,
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'a@example.com', roles: ['admin'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.member.update).not.toHaveBeenCalled();
      expect(mockDb.invitation.create).not.toHaveBeenCalled();
    });

    describe('invite to the caller own address', () => {
      const mockSelf = (role: string) => {
        (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
          id: 'user_caller',
          email: 'caller@example.com',
          emailVerified: true,
        });
        (mockDb.member.findFirst as jest.Mock).mockResolvedValue({
          id: 'member_caller',
          role,
          deactivated: false,
          isActive: true,
        });
      };

      it('refuses a role that the caller does not hold', async () => {
        mockSelf('admin');

        const results = await service.inviteMembers({
          ...baseParams,
          callerRole: 'admin',
          invites: [{ email: 'Caller@example.com', roles: ['owner'] }],
        });

        expect(results[0].success).toBe(false);
        expect(results[0].error).toContain('You cannot change your own role');
        expect(mockDb.member.update).not.toHaveBeenCalled();
        expect(mockDb.invitation.create).not.toHaveBeenCalled();
      });

      it('refuses a comma-joined role element that holds a new role', async () => {
        mockSelf('employee');

        const results = await service.inviteMembers({
          ...baseParams,
          invites: [{ email: 'caller@example.com', roles: ['employee, owner'] }],
        });

        expect(results[0].success).toBe(false);
        expect(mockDb.member.update).not.toHaveBeenCalled();
      });

      it('accepts roles that the caller already holds and changes nothing', async () => {
        mockSelf('admin,employee');

        const results = await service.inviteMembers({
          ...baseParams,
          invites: [{ email: 'caller@example.com', roles: ['admin'] }],
        });

        expect(results[0].success).toBe(true);
        expect(mockDb.member.update).not.toHaveBeenCalled();
        expect(mockDb.invitation.create).not.toHaveBeenCalled();
      });
    });

    it('unions roles for an active member re-added via the employee path', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue({
        id: 'user_existing',
        email: 'c@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue({
        id: 'member_existing',
        role: 'contractor',
        deactivated: false,
        isActive: true,
      });
      (mockDb.member.update as jest.Mock).mockResolvedValue({
        id: 'member_existing',
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'c@example.com', roles: ['employee'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.member.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'member_existing' },
          data: { role: 'contractor,employee' },
        }),
      );
    });

    it('should handle multiple invites', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.user.create as jest.Mock).mockResolvedValue({
        id: 'user_new',
        email: 'test@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'member_new',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({
        count: 5,
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [
          { email: 'emp1@example.com', roles: ['employee'] },
          { email: 'emp2@example.com', roles: ['contractor'] },
        ],
      });

      expect(results).toHaveLength(2);
      expect(results.every((r) => r.success)).toBe(true);
    });

    it('should continue processing when one invite fails', async () => {
      (mockDb.organization.findUnique as jest.Mock)
        .mockResolvedValueOnce(null) // First org lookup fails
        .mockResolvedValueOnce({ name: 'Test Org' }); // Second succeeds
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.user.create as jest.Mock).mockResolvedValue({
        id: 'user_new',
        email: 'test@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'member_new',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({
        count: 5,
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [
          { email: 'fail@example.com', roles: ['employee'] },
          { email: 'success@example.com', roles: ['employee'] },
        ],
      });

      expect(results).toHaveLength(2);
      expect(results[0].success).toBe(false);
      expect(results[1].success).toBe(true);
    });

    it('should handle email send failure gracefully', async () => {
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.user.create as jest.Mock).mockResolvedValue({
        id: 'user_new',
        email: 'emp@example.com',
      });
      (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.member.create as jest.Mock).mockResolvedValue({
        id: 'member_new',
      });
      (
        mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
      ).mockResolvedValue({
        count: 5,
      });
      mockTriggerEmail.mockRejectedValueOnce(new Error('Email service down'));

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [
          { email: 'emp@example.com', roles: ['employee'], sendPortalEmail: true },
        ],
      });

      // A portal email was requested but the send failed — the member is still
      // added and emailSent: false signals the UI to offer a resend.
      expect(results[0].success).toBe(true);
      expect(results[0].emailSent).toBe(false);
    });

    it('should create invitation for admin role invites', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.invitation.create as jest.Mock).mockResolvedValue({
        id: 'inv_new',
      });

      const results = await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'admin@example.com', roles: ['admin'] }],
      });

      expect(results[0].success).toBe(true);
      expect(mockDb.invitation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: 'admin@example.com',
            role: 'admin',
            status: 'pending',
          }),
        }),
      );
    });

    // Re-inviting the same address leaves only the newest link redeemable.
    it.each([
      ['employee', 'a%b@x.com', 'a\\%b@x.com'],
      ['employee', '_@x.com', '\\_@x.com'],
      ['admin', 'a_b@x.com', 'a\\_b@x.com'],
    ])(
      'looks up an existing %s user for %s with LIKE wildcards escaped',
      async (role, email, escaped) => {
        (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
        (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
          name: 'Test Org',
        });
        (mockDb.user.create as jest.Mock).mockResolvedValue({
          id: 'user_new',
          email,
        });
        (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
        (mockDb.member.create as jest.Mock).mockResolvedValue({ id: 'mem' });
        (mockDb.invitation.create as jest.Mock).mockResolvedValue({
          id: 'inv_new',
        });

        await service.inviteMembers({
          ...baseParams,
          invites: [{ email, roles: [role] }],
        });

        const userLookups = (mockDb.user.findFirst as jest.Mock).mock.calls
          .map(([args]) => args?.where?.email)
          .filter(Boolean);
        expect(userLookups.length).toBeGreaterThan(0);
        for (const filter of userLookups) {
          expect(filter).toEqual({ equals: escaped, mode: 'insensitive' });
        }
      },
    );

    it('keeps exact-address lookups unchanged for a plain address', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (mockDb.invitation.create as jest.Mock).mockResolvedValue({
        id: 'inv_new',
      });

      await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'admin@example.com', roles: ['admin'] }],
      });

      expect(mockDb.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            email: { equals: 'admin@example.com', mode: 'insensitive' },
          }),
        }),
      );
    });

    it('supersedes earlier pending invitations for the same address after creating the new one', async () => {
      (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
      (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      const createdAt = new Date('2026-02-01T00:00:00Z');
      (mockDb.invitation.create as jest.Mock).mockResolvedValue({
        id: 'inv_new',
        createdAt,
      });

      await service.inviteMembers({
        ...baseParams,
        invites: [{ email: 'admin@example.com', roles: ['admin'] }],
      });

      expect(supersedePendingInvitations).toHaveBeenCalledWith({
        organizationId: baseParams.organizationId,
        email: 'admin@example.com',
        keepInvitationId: 'inv_new',
        keepCreatedAt: createdAt,
      });
      expect(
        (supersedePendingInvitations as jest.Mock).mock.invocationCallOrder[0],
      ).toBeGreaterThan(
        (mockDb.invitation.create as jest.Mock).mock.invocationCallOrder[0],
      );
    });

    describe('email flow by role combination', () => {
      function setupNewUserInvite() {
        (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
        (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
          name: 'Test Org',
        });
        (mockDb.invitation.create as jest.Mock).mockResolvedValue({
          id: 'inv_new',
        });
      }

      it('admin + employee with portal checked: sends single app email with portal link', async () => {
        setupNewUserInvite();

        const results = await service.inviteMembers({
          ...baseParams,
          invites: [
            {
              email: 'both@example.com',
              roles: ['admin', 'employee'],
              sendPortalEmail: true,
            },
          ],
        });

        expect(results[0].success).toBe(true);
        expect(mockTriggerEmail).toHaveBeenCalledTimes(1);
        expect(mockInviteEmail).toHaveBeenCalledWith(
          expect.objectContaining({
            organizationName: 'Test Org',
            portalLink: expect.stringContaining('org_123'),
          }),
        );
        expect(mockInvitePortalEmail).not.toHaveBeenCalled();
      });

      it('employee only with portal checked: sends portal-only email', async () => {
        (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
          name: 'Test Org',
        });
        (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
        (mockDb.user.create as jest.Mock).mockResolvedValue({
          id: 'usr_emp',
          email: 'emp@example.com',
        });
        (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
        (mockDb.member.create as jest.Mock).mockResolvedValue({
          id: 'mem_emp',
        });
        (
          mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
        ).mockResolvedValue({ count: 5 });

        const results = await service.inviteMembers({
          ...baseParams,
          invites: [
            {
              email: 'emp@example.com',
              roles: ['employee'],
              sendPortalEmail: true,
            },
          ],
        });

        expect(results[0].success).toBe(true);
        expect(mockTriggerEmail).toHaveBeenCalledTimes(1);
        expect(mockInvitePortalEmail).toHaveBeenCalledWith(
          expect.objectContaining({
            organizationName: 'Test Org',
            email: 'emp@example.com',
          }),
        );
        expect(mockInviteEmail).not.toHaveBeenCalled();
      });

      // Regression: unchecking "Send portal invite email" when adding an
      // employee via "+ Add User" must add the member WITHOUT emailing them.
      // Previously the else-branch still sent an InviteEmail with a portal link.
      it('employee only with portal UNchecked: adds member silently, sends no email', async () => {
        (mockDb.organization.findUnique as jest.Mock).mockResolvedValue({
          name: 'Test Org',
        });
        (mockDb.user.findFirst as jest.Mock).mockResolvedValue(null);
        (mockDb.user.create as jest.Mock).mockResolvedValue({
          id: 'usr_emp',
          email: 'emp@example.com',
        });
        (mockDb.member.findFirst as jest.Mock).mockResolvedValue(null);
        (mockDb.member.create as jest.Mock).mockResolvedValue({ id: 'mem_emp' });
        (
          mockDb.employeeTrainingVideoCompletion.createMany as jest.Mock
        ).mockResolvedValue({ count: 5 });

        const results = await service.inviteMembers({
          ...baseParams,
          invites: [
            {
              email: 'emp@example.com',
              roles: ['employee'],
              sendPortalEmail: false,
            },
          ],
        });

        // Member is still created...
        expect(results[0].success).toBe(true);
        expect(mockDb.member.create).toHaveBeenCalled();
        // ...but NO email of any kind goes out when the portal invite is off.
        expect(mockTriggerEmail).not.toHaveBeenCalled();
        expect(mockInvitePortalEmail).not.toHaveBeenCalled();
        expect(mockInviteEmail).not.toHaveBeenCalled();
        // And no false "could not be sent" warning leaks to the UI.
        expect(results[0].emailSent).toBeUndefined();
      });

      it('admin only (no portal): sends app email without portal link', async () => {
        setupNewUserInvite();

        const results = await service.inviteMembers({
          ...baseParams,
          invites: [
            {
              email: 'admin@example.com',
              roles: ['admin'],
              sendPortalEmail: false,
            },
          ],
        });

        expect(results[0].success).toBe(true);
        expect(mockTriggerEmail).toHaveBeenCalledTimes(1);
        expect(mockInviteEmail).toHaveBeenCalledWith(
          expect.objectContaining({ organizationName: 'Test Org' }),
        );
        expect(mockInviteEmail).toHaveBeenCalledWith(
          expect.not.objectContaining({
            portalLink: expect.anything(),
          }),
        );
        expect(mockInvitePortalEmail).not.toHaveBeenCalled();
      });

      it('admin with portal checked but no compliance obligation: sends app email without portal', async () => {
        setupNewUserInvite();

        const results = await service.inviteMembers({
          ...baseParams,
          invites: [
            {
              email: 'admin2@example.com',
              roles: ['admin'],
              sendPortalEmail: true,
            },
          ],
        });

        expect(results[0].success).toBe(true);
        expect(mockTriggerEmail).toHaveBeenCalledTimes(1);
        expect(mockInviteEmail).toHaveBeenCalledWith(
          expect.objectContaining({ organizationName: 'Test Org' }),
        );
        expect(mockInvitePortalEmail).not.toHaveBeenCalled();
      });
    });
  });
});

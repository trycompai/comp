import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PeopleService } from './people.service';
import { FleetService } from '../lib/fleet.service';
import { TimelinesService } from '../timelines/timelines.service';
import { MemberValidator } from './utils/member-validator';
import { MemberQueries } from './utils/member-queries';

// Mock the database. Includes a stand-in Prisma.PrismaClientKnownRequestError
// so the service's `instanceof` error-code branches can be exercised.
jest.mock('@db', () => ({
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code: string;
      constructor(message: string, { code }: { code: string }) {
        super(message);
        this.code = code;
        this.name = 'PrismaClientKnownRequestError';
      }
    },
  },
  db: {
    member: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    task: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    policy: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    risk: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    vendor: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    session: {
      deleteMany: jest.fn(),
    },
    organization: {
      findUnique: jest.fn(),
    },
    organizationRole: {
      findMany: jest.fn(),
    },
    organizationChart: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    user: {
      update: jest.fn(),
    },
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
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: {
      organization: ['read', 'update', 'delete'],
      member: ['create', 'read', 'update', 'delete'],
    },
    admin: {
      organization: ['read', 'update'],
      member: ['create', 'read', 'update', 'delete'],
    },
    auditor: { organization: ['read'], member: ['read'] },
    employee: { compliance: ['required'] },
    contractor: { compliance: ['required'] },
  },
  parseRolePermissions: (value: unknown) =>
    typeof value === 'string' ? JSON.parse(value) : value,
}));

jest.mock('@trycompai/email', () => ({
  isUserUnsubscribed: jest.fn().mockResolvedValue(false),
  sendUnassignedItemsNotificationEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('./utils/member-validator');
jest.mock('./utils/member-queries');
jest.mock('./utils/login-email-change');
jest.mock('./utils/cancel-removed-member-invitations');
jest.mock('./utils/member-name-change');

import { authorizeMemberNameChange } from './utils/member-name-change';
import { db, Prisma } from '@db';
import {
  notifyLoginEmailChanged,
  validateLoginEmailChange,
} from './utils/login-email-change';

describe('PeopleService', () => {
  let service: PeopleService;
  let fleetService: jest.Mocked<FleetService>;

  const mockFleetService = {
    removeHostsByLabel: jest.fn(),
    getHostsByLabel: jest.fn(),
    removeHostById: jest.fn(),
  };

  const mockTimelinesService = {};

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PeopleService,
        { provide: FleetService, useValue: mockFleetService },
        { provide: TimelinesService, useValue: mockTimelinesService },
      ],
    }).compile();

    service = module.get<PeopleService>(PeopleService);
    fleetService = module.get(FleetService);

    jest.clearAllMocks();
  });

  describe('findAllByOrganization', () => {
    it('should return all members for an organization', async () => {
      const mockMembers = [
        { id: 'mem_1', user: { name: 'Alice' } },
        { id: 'mem_2', user: { name: 'Bob' } },
      ];

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findAllByOrganization as jest.Mock).mockResolvedValue(
        mockMembers,
      );

      const result = await service.findAllByOrganization('org_123');

      expect(result).toEqual(mockMembers);
      expect(result).toHaveLength(2);
      expect(MemberValidator.validateOrganization).toHaveBeenCalledWith(
        'org_123',
      );
    });

    it('should throw NotFoundException when organization does not exist', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockRejectedValue(
        new NotFoundException('Organization not found'),
      );

      await expect(
        service.findAllByOrganization('org_nonexistent'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('findById', () => {
    it('should return a member by ID', async () => {
      const mockMember = {
        id: 'mem_1',
        user: { name: 'Alice', email: 'alice@test.com' },
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        mockMember,
      );

      const result = await service.findById('mem_1', 'org_123');

      expect(result).toEqual(mockMember);
      expect(MemberQueries.findByIdInOrganization).toHaveBeenCalledWith(
        'mem_1',
        'org_123',
      );
    });

    it('should throw NotFoundException when member does not exist', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        null,
      );

      await expect(service.findById('mem_none', 'org_123')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('create', () => {
    it('should create a new member', async () => {
      const createData = {
        userId: 'usr_new',
        role: 'employee',
        department: 'engineering',
      };
      const createdMember = {
        id: 'mem_new',
        user: { name: 'NewUser' },
        role: 'employee',
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateUser as jest.Mock).mockResolvedValue(undefined);
      (MemberValidator.validateUserNotMember as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.createMember as jest.Mock).mockResolvedValue(
        createdMember,
      );

      jest
        .mocked(db.member)
        .findFirst.mockImplementation(
          jest.fn().mockResolvedValue({ role: 'owner' }),
        );
      const result = await service.create({
        organizationId: 'org_123',
        createData,
        authContext: {
          organizationId: 'org_123',
          authType: 'session',
          isApiKey: false,
          isPlatformAdmin: false,
          userId: 'usr_caller',
          userRoles: ['owner'],
        },
      });

      expect(result).toEqual(createdMember);
      expect(MemberQueries.createMember).toHaveBeenCalledWith(
        'org_123',
        createData,
      );
    });

    describe('user active in another organization', () => {
      const ownerContext = {
        organizationId: 'org_123',
        authType: 'session' as const,
        isApiKey: false,
        isPlatformAdmin: false,
        userId: 'usr_caller',
        userRoles: ['owner'],
      };

      beforeEach(() => {
        (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
          undefined,
        );
        (MemberValidator.validateUser as jest.Mock).mockResolvedValue(
          undefined,
        );
        (MemberValidator.validateUserNotMember as jest.Mock).mockResolvedValue(
          undefined,
        );
        (
          MemberValidator.validateUserNotInOtherOrganization as jest.Mock
        ).mockRejectedValueOnce(
          new BadRequestException('belongs to another organization'),
        );
        jest
          .mocked(db.member)
          .findFirst.mockImplementation(
            jest.fn().mockResolvedValue({ role: 'owner' }),
          );
      });

      it('create refuses and adds no member', async () => {
        await expect(
          service.create({
            organizationId: 'org_123',
            createData: { userId: 'usr_elsewhere', role: 'employee' },
            authContext: ownerContext,
          }),
        ).rejects.toThrow(BadRequestException);
        expect(
          MemberValidator.validateUserNotInOtherOrganization,
        ).toHaveBeenCalledWith('usr_elsewhere', 'org_123');
        expect(MemberQueries.createMember).not.toHaveBeenCalled();
      });

      it('bulkCreate reports the user as failed and adds no member', async () => {
        const result = await service.bulkCreate({
          organizationId: 'org_123',
          bulkCreateData: {
            members: [{ userId: 'usr_elsewhere', role: 'employee' }],
          },
          authContext: ownerContext,
        });

        expect(result.errors).toEqual([
          expect.objectContaining({ index: 0, userId: 'usr_elsewhere' }),
        ]);
        expect(MemberQueries.createMember).not.toHaveBeenCalled();
      });
    });

    it('should throw when user is already a member', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateUser as jest.Mock).mockResolvedValue(undefined);
      (MemberValidator.validateUserNotMember as jest.Mock).mockRejectedValue(
        new BadRequestException('User is already a member'),
      );

      await expect(
        service.create({
          organizationId: 'org_123',
          createData: { userId: 'usr_dup', role: 'employee' },
          authContext: {
            organizationId: 'org_123',
            authType: 'api-key',
            isApiKey: true,
            isPlatformAdmin: false,
            userRoles: null,
            apiKeyScopes: ['member:create'],
          },
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('updateById', () => {
    const setupCallerMember = (
      callerUserId: string,
      organizationId: string,
      role: string,
    ) => {
      (db.member.findFirst as jest.Mock).mockImplementation(
        (args: { where: { userId?: string; organizationId?: string } }) => {
          if (
            args?.where?.userId === callerUserId &&
            args?.where?.organizationId === organizationId
          ) {
            return Promise.resolve({
              id: 'mem_caller',
              userId: callerUserId,
              organizationId,
              role,
            });
          }
          return Promise.resolve(null);
        },
      );
    };

    it('should update a member', async () => {
      const updateData = { role: 'auditor' };
      const existingMember = {
        id: 'mem_1',
        userId: 'usr_target',
        role: 'employee',
      };
      const updatedMember = {
        id: 'mem_1',
        user: { name: 'Alice' },
        role: 'auditor',
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
        existingMember,
      );
      (MemberQueries.updateMember as jest.Mock).mockResolvedValue(
        updatedMember,
      );
      setupCallerMember('usr_caller', 'org_123', 'admin,auditor');

      const result = await service.updateById(
        'mem_1',
        'org_123',
        updateData as any,
        { userId: 'usr_caller' },
      );

      expect(result).toEqual(updatedMember);
      expect(MemberQueries.updateMember).toHaveBeenCalledWith(
        'mem_1',
        'org_123',
        updateData,
      );
    });

    describe('name change', () => {
      const existingMember = {
        id: 'mem_1',
        userId: 'usr_target',
        role: 'employee',
        isActive: true,
        deactivated: false,
      };

      beforeEach(() => {
        (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
          undefined,
        );
        (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
          existingMember,
        );
      });

      // User.name is global; one tenant must not rewrite a shared account's name.
      it('checks the name change and writes nothing when it is refused', async () => {
        (authorizeMemberNameChange as jest.Mock).mockRejectedValueOnce(
          new ForbiddenException('shared'),
        );

        await expect(
          service.updateById('mem_1', 'org_123', { name: 'Pwned' }, {
            userId: 'usr_caller',
          }),
        ).rejects.toThrow(ForbiddenException);
        expect(authorizeMemberNameChange).toHaveBeenCalledWith({
          organizationId: 'org_123',
          targetMember: existingMember,
          actor: { userId: 'usr_caller' },
        });
        expect(MemberQueries.updateMember).not.toHaveBeenCalled();
      });

      it('does not check when the name is not being changed', async () => {
        (MemberQueries.updateMember as jest.Mock).mockResolvedValue({ id: 'mem_1', user: { name: 'Alice' } });
        await service.updateById('mem_1', 'org_123', { onboardDate: '2026-01-01' }, {
          userId: 'usr_caller',
        });
        expect(authorizeMemberNameChange).not.toHaveBeenCalled();
      });
    });

    describe('login email change', () => {
      const existingMember = {
        id: 'mem_1',
        userId: 'usr_target',
        role: 'employee',
      };
      const updatedMember = {
        id: 'mem_1',
        user: { name: 'Alice' },
        role: 'employee',
      };

      beforeEach(() => {
        (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
          undefined,
        );
        (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
          existingMember,
        );
        (MemberQueries.updateMember as jest.Mock).mockResolvedValue(
          updatedMember,
        );
      });

      it('applies the normalized email and notifies both addresses', async () => {
        (validateLoginEmailChange as jest.Mock).mockResolvedValue({
          oldEmail: 'old@company.dev',
          newEmail: 'new@company.io',
        });

        await service.updateById('mem_1', 'org_123', {
          email: ' New@Company.IO ',
        });

        expect(validateLoginEmailChange).toHaveBeenCalledWith({
          userId: 'usr_target',
          organizationId: 'org_123',
          requestedEmail: ' New@Company.IO ',
        });
        expect(MemberQueries.updateMember).toHaveBeenCalledWith(
          'mem_1',
          'org_123',
          { email: 'new@company.io' },
        );
        expect(notifyLoginEmailChanged).toHaveBeenCalledWith(
          expect.objectContaining({
            organizationId: 'org_123',
            change: {
              oldEmail: 'old@company.dev',
              newEmail: 'new@company.io',
            },
          }),
        );
      });

      it('drops a no-op email change and does not notify', async () => {
        (validateLoginEmailChange as jest.Mock).mockResolvedValue(null);

        await service.updateById('mem_1', 'org_123', {
          email: 'old@company.dev',
          department: 'it',
        });

        expect(MemberQueries.updateMember).toHaveBeenCalledWith(
          'mem_1',
          'org_123',
          { department: 'it' },
        );
        expect(notifyLoginEmailChanged).not.toHaveBeenCalled();
      });

      it('rejects combining a userId reassignment with an email change', async () => {
        await expect(
          service.updateById('mem_1', 'org_123', {
            userId: 'usr_other',
            email: 'new@company.io',
          }),
        ).rejects.toThrow(BadRequestException);

        expect(validateLoginEmailChange).not.toHaveBeenCalled();
        expect(MemberQueries.updateMember).not.toHaveBeenCalled();
      });

      it('returns the member without writing when the no-op email is the only field', async () => {
        (validateLoginEmailChange as jest.Mock).mockResolvedValue(null);
        (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
          updatedMember,
        );

        const result = await service.updateById('mem_1', 'org_123', {
          email: 'old@company.dev',
        });

        expect(result).toEqual(updatedMember);
        expect(MemberQueries.updateMember).not.toHaveBeenCalled();
        // Must include deactivated members — the update path accepts them,
        // so the no-op return can't silently 404 on a deactivated member.
        expect(MemberQueries.findByIdInOrganization).toHaveBeenCalledWith(
          'mem_1',
          'org_123',
          { includeDeactivated: true },
        );
      });

      it('translates a unique-constraint race on the write into a 409', async () => {
        (validateLoginEmailChange as jest.Mock).mockResolvedValue({
          oldEmail: 'old@company.dev',
          newEmail: 'new@company.io',
        });
        (MemberQueries.updateMember as jest.Mock).mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: 'test',
          }),
        );

        await expect(
          service.updateById('mem_1', 'org_123', { email: 'new@company.io' }),
        ).rejects.toThrow(ConflictException);
      });

      it('propagates ConflictException from validation without wrapping', async () => {
        (validateLoginEmailChange as jest.Mock).mockRejectedValue(
          new ConflictException(
            'That email is already used by another account',
          ),
        );

        await expect(
          service.updateById('mem_1', 'org_123', {
            email: 'taken@company.io',
          }),
        ).rejects.toThrow(ConflictException);

        expect(MemberQueries.updateMember).not.toHaveBeenCalled();
        expect(notifyLoginEmailChanged).not.toHaveBeenCalled();
      });
    });

    it('should validate new userId when changing user', async () => {
      const updateData = { userId: 'usr_new' };
      const existingMember = {
        id: 'mem_1',
        userId: 'usr_old',
        role: 'employee',
      };
      const updatedMember = {
        id: 'mem_1',
        user: { name: 'New' },
        role: 'employee',
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
        existingMember,
      );
      (MemberValidator.validateUser as jest.Mock).mockResolvedValue(undefined);
      (MemberValidator.validateUserNotMember as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.updateMember as jest.Mock).mockResolvedValue(
        updatedMember,
      );
      setupCallerMember('usr_caller', 'org_123', 'admin');

      await service.updateById('mem_1', 'org_123', updateData as any, {
        userId: 'usr_caller',
      });

      expect(MemberValidator.validateUser).toHaveBeenCalledWith('usr_new');
      expect(MemberValidator.validateUserNotMember).toHaveBeenCalledWith(
        'usr_new',
        'org_123',
        'mem_1',
      );
    });

    it('should throw NotFoundException when member does not exist', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateMemberExists as jest.Mock).mockRejectedValue(
        new NotFoundException('Member not found'),
      );
      setupCallerMember('usr_caller', 'org_123', 'admin');

      await expect(
        service.updateById('mem_none', 'org_123', {} as any, {
          userId: 'usr_caller',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    describe('role authorization', () => {
      const targetMember = {
        id: 'mem_target',
        userId: 'usr_target',
        role: 'employee',
      };

      beforeEach(() => {
        (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
          undefined,
        );
        (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
          targetMember,
        );
        (MemberQueries.updateMember as jest.Mock).mockResolvedValue({
          id: 'mem_target',
          user: { name: 'Target' },
          role: 'employee',
        });
        setCustomRoles({});
      });

      const setCustomRoles = (roles: Record<string, object>) => {
        (db.organizationRole.findMany as jest.Mock).mockImplementation(
          (args: { where: { name: { in: string[] } } }) =>
            Promise.resolve(
              args.where.name.in
                .filter((name) => Object.hasOwn(roles, name))
                .map((name) => ({
                  name,
                  permissions: JSON.stringify(roles[name]),
                })),
            ),
        );
      };

      const setTargetRole = (role: string) => {
        (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue({
          ...targetMember,
          role,
        });
      };

      const updateRole = (role: string) =>
        service.updateById(
          'mem_target',
          'org_123',
          { role },
          {
            userId: 'usr_caller',
          },
        );

      const PEOPLE_EDITOR = { member: ['read', 'update'], app: ['read'] };

      it('should forbid admin from assigning owner role to themselves', async () => {
        const callerMember = {
          id: 'mem_self',
          userId: 'usr_caller',
          role: 'admin',
        };
        (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
          callerMember,
        );
        setupCallerMember('usr_caller', 'org_123', 'admin');

        await expect(
          service.updateById('mem_self', 'org_123', { role: 'owner' } as any, {
            userId: 'usr_caller',
          }),
        ).rejects.toThrow(ForbiddenException);
      });

      it('should forbid admin from assigning owner role to another user', async () => {
        setupCallerMember('usr_caller', 'org_123', 'admin');

        await expect(
          service.updateById(
            'mem_target',
            'org_123',
            { role: 'owner' } as any,
            { userId: 'usr_caller' },
          ),
        ).rejects.toThrow(ForbiddenException);
      });

      it('should forbid admin from changing their own role at all', async () => {
        const callerMember = {
          id: 'mem_self',
          userId: 'usr_caller',
          role: 'admin',
        };
        (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
          callerMember,
        );
        setupCallerMember('usr_caller', 'org_123', 'admin');

        await expect(
          service.updateById(
            'mem_self',
            'org_123',
            { role: 'auditor' } as any,
            { userId: 'usr_caller' },
          ),
        ).rejects.toThrow(ForbiddenException);
      });

      it('should reject a role that is neither built-in nor a custom role of the org', async () => {
        setupCallerMember('usr_caller', 'org_123', 'owner');

        await expect(updateRole('custom_special')).rejects.toThrow(
          BadRequestException,
        );
        expect(MemberQueries.updateMember).not.toHaveBeenCalled();
      });

      it.each(['employee', 'auditor,contractor', 'people-editor'])(
        'should allow admin to set another admin to %s',
        async (role) => {
          setupCallerMember('usr_caller', 'org_123', 'admin');
          setTargetRole('admin');
          setCustomRoles({ 'people-editor': PEOPLE_EDITOR });

          await expect(updateRole(role)).resolves.toBeDefined();
          expect(MemberQueries.updateMember).toHaveBeenCalled();
        },
      );

      it('should forbid admin from changing the other roles of an owner', async () => {
        setupCallerMember('usr_caller', 'org_123', 'admin');
        setTargetRole('owner');

        await expect(updateRole('owner,auditor')).rejects.toThrow(
          ForbiddenException,
        );
        expect(MemberQueries.updateMember).not.toHaveBeenCalled();
      });

      describe('partial member access (member:read+update custom role)', () => {
        beforeEach(() => {
          setupCallerMember('usr_caller', 'org_123', 'people-editor');
          setCustomRoles({
            'people-editor': PEOPLE_EDITOR,
            'evidence-admin': { evidence: ['read', 'update'] },
          });
        });

        it.each(['admin', 'auditor', 'evidence-admin'])(
          'should forbid granting %s',
          async (role) => {
            await expect(updateRole(role)).rejects.toThrow(ForbiddenException);
            expect(MemberQueries.updateMember).not.toHaveBeenCalled();
          },
        );

        it('should forbid demoting a member who holds a role it cannot assign', async () => {
          setTargetRole('admin');

          await expect(updateRole('employee')).rejects.toThrow(
            ForbiddenException,
          );
          expect(MemberQueries.updateMember).not.toHaveBeenCalled();
        });

        it('should allow moving an employee to contractor', async () => {
          await expect(updateRole('contractor')).resolves.toBeDefined();
          expect(MemberQueries.updateMember).toHaveBeenCalled();
        });
      });

      it('should allow admin to assign auditor to another user', async () => {
        setupCallerMember('usr_caller', 'org_123', 'admin,auditor');

        await expect(
          service.updateById(
            'mem_target',
            'org_123',
            { role: 'auditor' } as any,
            { userId: 'usr_caller' },
          ),
        ).resolves.toBeDefined();

        expect(MemberQueries.updateMember).toHaveBeenCalled();
      });

      it('should allow owner to demote/promote others without using owner role', async () => {
        setupCallerMember('usr_caller', 'org_123', 'owner');

        await expect(
          service.updateById(
            'mem_target',
            'org_123',
            { role: 'admin' } as any,
            { userId: 'usr_caller' },
          ),
        ).resolves.toBeDefined();

        expect(MemberQueries.updateMember).toHaveBeenCalled();
      });

      it('should forbid demoting the owner via this endpoint (downgrade requires transfer-ownership)', async () => {
        const ownerTarget = {
          id: 'mem_target',
          userId: 'usr_target',
          role: 'owner',
        };
        (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
          ownerTarget,
        );
        setupCallerMember('usr_caller', 'org_123', 'owner');

        await expect(
          service.updateById(
            'mem_target',
            'org_123',
            { role: 'admin' } as any,
            { userId: 'usr_caller' },
          ),
        ).rejects.toThrow(ForbiddenException);
      });

      it('should forbid update when caller is not a member of the org', async () => {
        (db.member.findFirst as jest.Mock).mockResolvedValue(null);

        await expect(
          service.updateById(
            'mem_target',
            'org_123',
            { role: 'auditor' } as any,
            { userId: 'usr_caller' },
          ),
        ).rejects.toThrow(ForbiddenException);
      });

      it('should skip role authorization when role is not being changed', async () => {
        // When role is not in the update payload, no caller-role lookup or
        // self-mod check happens — non-role updates flow through unchanged.
        await expect(
          service.updateById(
            'mem_target',
            'org_123',
            { jobTitle: 'Director' } as any,
            { userId: 'usr_caller' },
          ),
        ).resolves.toBeDefined();
      });
    });
  });

  describe('deleteById', () => {
    const mockMember = {
      id: 'mem_1',
      userId: 'usr_1',
      role: 'employee',
      fleetDmLabelId: null,
      user: {
        id: 'usr_1',
        name: 'Alice',
        email: 'alice@test.com',
        role: 'user',
      },
    };

    beforeEach(() => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      // Mock empty assignments
      (db.task.findMany as jest.Mock).mockResolvedValue([]);
      (db.policy.findMany as jest.Mock).mockResolvedValue([]);
      (db.risk.findMany as jest.Mock).mockResolvedValue([]);
      (db.vendor.findMany as jest.Mock).mockResolvedValue([]);
      (db.task.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
      (db.policy.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
      (db.risk.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
      (db.vendor.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
      (db.member.update as jest.Mock).mockResolvedValue({});
      (db.session.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
      (db.organization.findUnique as jest.Mock).mockResolvedValue({
        name: 'Test Org',
      });
      (db.member.findFirst as jest.Mock).mockResolvedValue(mockMember);
    });

    it('should deactivate a member successfully', async () => {
      const result = await service.deleteById('mem_1', 'org_123', 'usr_actor');

      expect(result.success).toBe(true);
      expect(result.deletedMember.id).toBe('mem_1');
      const updateCall = (db.member.update as jest.Mock).mock.calls[0]?.[0];
      expect(updateCall.where).toEqual({
        id: 'mem_1',
        organizationId: 'org_123',
      });
      expect(updateCall.data.deactivated).toBe(true);
      expect(updateCall.data.isActive).toBe(false);
      expect(updateCall.data.offboardDate).toBeInstanceOf(Date);
      expect(db.session.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'usr_1' },
      });
    });

    it('should throw ForbiddenException when deleting an owner', async () => {
      (db.member.findFirst as jest.Mock).mockResolvedValue({
        ...mockMember,
        role: 'owner',
      });

      await expect(
        service.deleteById('mem_1', 'org_123', 'usr_actor'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException when deleting a platform admin', async () => {
      (db.member.findFirst as jest.Mock).mockResolvedValue({
        ...mockMember,
        user: { ...mockMember.user, role: 'admin' },
      });

      await expect(
        service.deleteById('mem_1', 'org_123', 'usr_actor'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw ForbiddenException when deleting yourself', async () => {
      await expect(
        service.deleteById('mem_1', 'org_123', 'usr_1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should throw NotFoundException when member does not exist', async () => {
      (db.member.findFirst as jest.Mock).mockResolvedValue(null);

      await expect(
        service.deleteById('mem_none', 'org_123', 'usr_actor'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should clear assignments and notify owner', async () => {
      const tasks = [{ id: 't1', title: 'Task 1' }];
      const policies = [{ id: 'p1', name: 'Policy 1' }];
      (db.task.findMany as jest.Mock).mockResolvedValue(tasks);
      (db.policy.findMany as jest.Mock).mockResolvedValue(policies);

      await service.deleteById('mem_1', 'org_123', 'usr_actor');

      expect(db.task.updateMany).toHaveBeenCalledWith({
        where: { assigneeId: 'mem_1', organizationId: 'org_123' },
        data: { assigneeId: null },
      });
      expect(db.policy.updateMany).toHaveBeenCalledWith({
        where: { assigneeId: 'mem_1', organizationId: 'org_123' },
        data: { assigneeId: null },
      });
    });

    it('should remove fleet hosts when fleetDmLabelId exists', async () => {
      (db.member.findFirst as jest.Mock).mockResolvedValue({
        ...mockMember,
        fleetDmLabelId: 42,
      });
      mockFleetService.removeHostsByLabel.mockResolvedValue({
        deletedCount: 2,
        failedCount: 0,
      });

      await service.deleteById('mem_1', 'org_123', 'usr_actor');

      expect(fleetService.removeHostsByLabel).toHaveBeenCalledWith({
        fleetDmLabelId: 42,
        ownerId: 'mem_1',
      });
    });

    describe('when skipOffboarding is true', () => {
      it('should set offboardDate to null to clear any pre-existing date', async () => {
        await service.deleteById('mem_1', 'org_123', 'usr_actor', {
          skipOffboarding: true,
        });

        const updateCall = (db.member.update as jest.Mock).mock.calls[0]?.[0];
        expect(updateCall.data).toEqual({
          deactivated: true,
          isActive: false,
          offboardDate: null,
        });
      });

      it('should not collect assigned items or notify the owner', async () => {
        await service.deleteById('mem_1', 'org_123', 'usr_actor', {
          skipOffboarding: true,
        });

        // collectAssignedItems is skipped — no findMany on tasks/policies/risks/vendors
        expect(db.task.findMany).not.toHaveBeenCalled();
        expect(db.policy.findMany).not.toHaveBeenCalled();
        expect(db.risk.findMany).not.toHaveBeenCalled();
        expect(db.vendor.findMany).not.toHaveBeenCalled();
        // notifyOwnerOfUnassignedItems is skipped — no owner lookup
        expect(db.organization.findUnique).not.toHaveBeenCalled();
      });

      it('should still clear assignments and delete sessions', async () => {
        await service.deleteById('mem_1', 'org_123', 'usr_actor', {
          skipOffboarding: true,
        });

        expect(db.task.updateMany).toHaveBeenCalledWith({
          where: { assigneeId: 'mem_1', organizationId: 'org_123' },
          data: { assigneeId: null },
        });
        expect(db.session.deleteMany).toHaveBeenCalledWith({
          where: { userId: 'usr_1' },
        });
      });
    });
  });

  describe('reactivateById — reinstatement applies the role ceiling', () => {
    const ACTOR = { userId: 'usr_caller' };

    const setupReinstatement = ({
      callerRole,
      targetRole,
      customRoles = {},
    }: {
      callerRole: string;
      targetRole: string;
      customRoles?: Record<string, object>;
    }) => {
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        null, // deactivated members are excluded by this lookup
      );
      (db.member.findFirst as jest.Mock).mockImplementation(
        (args: { where: { id?: string; userId?: string } }) => {
          if (args?.where?.id === 'mem_target') {
            return Promise.resolve({
              id: 'mem_target',
              userId: 'usr_target',
              organizationId: 'org_123',
              role: targetRole,
              isActive: false,
              deactivated: true,
            });
          }
          if (args?.where?.userId === 'usr_caller') {
            return Promise.resolve({
              id: 'mem_caller',
              userId: 'usr_caller',
              organizationId: 'org_123',
              role: callerRole,
            });
          }
          return Promise.resolve(null);
        },
      );
      (db.organizationRole.findMany as jest.Mock).mockImplementation(
        (args: { where: { name: { in: string[] } } }) =>
          Promise.resolve(
            args.where.name.in
              .filter((name) => Object.hasOwn(customRoles, name))
              .map((name) => ({
                name,
                permissions: JSON.stringify(customRoles[name]),
              })),
          ),
      );
      (db.member.update as jest.Mock).mockResolvedValue({
        id: 'mem_target',
        user: { name: 'Target' },
        role: targetRole,
      });
    };

    // FAILS BEFORE THE FIX: reactivateById ignores the caller entirely, so the
    // stored admin is handed back and db.member.update is called.
    it('forbids a partial member:update caller from reinstating a stored admin', async () => {
      setupReinstatement({
        callerRole: 'people-editor',
        targetRole: 'admin',
        customRoles: { 'people-editor': { member: ['read', 'update'] } },
      });

      await expect(
        service.reactivateById({
          memberId: 'mem_target',
          organizationId: 'org_123',
          actor: ACTOR,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(db.member.update).not.toHaveBeenCalled();
    });

    // FAILS BEFORE THE FIX (same reason): an admin can currently reinstate an
    // owner-holding row; owners cannot be removed through deleteById, but they
    // can be offboarded/deactivated elsewhere.
    it('forbids an admin from reinstating a member who holds the owner role', async () => {
      setupReinstatement({ callerRole: 'admin', targetRole: 'owner' });

      await expect(
        service.reactivateById({
          memberId: 'mem_target',
          organizationId: 'org_123',
          actor: ACTOR,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(db.member.update).not.toHaveBeenCalled();
    });

    it('still reinstates an employee for an admin caller', async () => {
      setupReinstatement({ callerRole: 'admin', targetRole: 'employee' });

      await expect(
        service.reactivateById({
          memberId: 'mem_target',
          organizationId: 'org_123',
          actor: ACTOR,
        }),
      ).resolves.toBeDefined();

      expect(db.member.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'mem_target', organizationId: 'org_123' },
          data: { deactivated: false, isActive: true },
        }),
      );
    });

    it('reinstates a stored admin for an owner caller', async () => {
      setupReinstatement({ callerRole: 'owner', targetRole: 'admin' });

      await expect(
        service.reactivateById({
          memberId: 'mem_target',
          organizationId: 'org_123',
          actor: ACTOR,
        }),
      ).resolves.toBeDefined();

      expect(db.member.update).toHaveBeenCalled();
    });
  });

  describe('updateById — { isActive: true } is a reinstatement', () => {
    const dormantAdmin = {
      id: 'mem_target',
      userId: 'usr_target',
      role: 'admin',
      isActive: false,
      deactivated: true,
    };

    const setupCaller = (
      role: string,
      customRoles: Record<string, object> = {},
    ) => {
      (db.member.findFirst as jest.Mock).mockImplementation(
        (args: { where: { userId?: string } }) =>
          args?.where?.userId === 'usr_caller'
            ? Promise.resolve({
                id: 'mem_caller',
                userId: 'usr_caller',
                organizationId: 'org_123',
                role,
              })
            : Promise.resolve(null),
      );
      (db.organizationRole.findMany as jest.Mock).mockImplementation(
        (args: { where: { name: { in: string[] } } }) =>
          Promise.resolve(
            args.where.name.in
              .filter((name) => Object.hasOwn(customRoles, name))
              .map((name) => ({
                name,
                permissions: JSON.stringify(customRoles[name]),
              })),
          ),
      );
    };

    // FAILS BEFORE THE FIX: with no `role` in the body, authorizeRoleChange is
    // skipped and MemberQueries.updateMember clears `deactivated`, restoring admin.
    it('forbids a partial member:update caller from re-activating a stored admin', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue(
        dormantAdmin,
      );
      setupCaller('people-editor', {
        'people-editor': { member: ['read', 'update'] },
      });

      await expect(
        service.updateById(
          'mem_target',
          'org_123',
          { isActive: true },
          {
            userId: 'usr_caller',
          },
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(MemberQueries.updateMember).not.toHaveBeenCalled();
    });

    it('forbids an admin from re-activating a member who holds the owner role', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue({
        ...dormantAdmin,
        role: 'owner',
      });
      setupCaller('admin');

      await expect(
        service.updateById(
          'mem_target',
          'org_123',
          { isActive: true },
          {
            userId: 'usr_caller',
          },
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(MemberQueries.updateMember).not.toHaveBeenCalled();
    });

    it('re-activates an employee for an admin caller', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue({
        ...dormantAdmin,
        role: 'employee',
      });
      (MemberQueries.updateMember as jest.Mock).mockResolvedValue({
        id: 'mem_target',
        user: { name: 'Target' },
        role: 'employee',
      });
      setupCaller('admin');

      await expect(
        service.updateById(
          'mem_target',
          'org_123',
          { isActive: true },
          {
            userId: 'usr_caller',
          },
        ),
      ).resolves.toBeDefined();

      expect(MemberQueries.updateMember).toHaveBeenCalled();
    });

    it('does not run the ceiling for a plain edit of an already-active member', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberValidator.validateMemberExists as jest.Mock).mockResolvedValue({
        ...dormantAdmin,
        isActive: true,
        deactivated: false,
      });
      (MemberQueries.updateMember as jest.Mock).mockResolvedValue({
        id: 'mem_target',
        user: { name: 'Target' },
        role: 'admin',
      });
      setupCaller('people-editor', {
        'people-editor': { member: ['read', 'update'] },
      });

      await expect(
        service.updateById(
          'mem_target',
          'org_123',
          { isActive: true, jobTitle: 'Director' },
          { userId: 'usr_caller' },
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('unlinkDevice', () => {
    it('should unlink a device from a member', async () => {
      const member = {
        id: 'mem_1',
        fleetDmLabelId: 42,
        user: { name: 'Alice' },
      };
      const unlinked = {
        id: 'mem_1',
        fleetDmLabelId: null,
        user: { name: 'Alice' },
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        member,
      );
      (MemberQueries.unlinkDevice as jest.Mock).mockResolvedValue(unlinked);
      mockFleetService.removeHostsByLabel.mockResolvedValue({
        deletedCount: 1,
        failedCount: 0,
      });

      const result = await service.unlinkDevice('mem_1', 'org_123');

      expect(result.fleetDmLabelId).toBeNull();
      expect(fleetService.removeHostsByLabel).toHaveBeenCalledWith({
        fleetDmLabelId: 42,
        ownerId: 'mem_1',
      });
      expect(MemberQueries.unlinkDevice).toHaveBeenCalledWith(
        'mem_1',
        'org_123',
      );
    });

    it('should skip fleet removal when no label exists', async () => {
      const member = {
        id: 'mem_1',
        fleetDmLabelId: null,
        user: { name: 'Alice' },
      };
      const unlinked = { ...member };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        member,
      );
      (MemberQueries.unlinkDevice as jest.Mock).mockResolvedValue(unlinked);

      await service.unlinkDevice('mem_1', 'org_123');

      expect(fleetService.removeHostsByLabel).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when member not found', async () => {
      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        null,
      );

      await expect(service.unlinkDevice('mem_none', 'org_123')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('removeHostById', () => {
    it('should remove a specific host', async () => {
      const member = {
        id: 'mem_1',
        fleetDmLabelId: 42,
        user: { name: 'Alice' },
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        member,
      );
      mockFleetService.getHostsByLabel.mockResolvedValue({
        hosts: [{ id: 100 }, { id: 200 }],
      });
      mockFleetService.removeHostById.mockResolvedValue(undefined);

      const result = await service.removeHostById('mem_1', 'org_123', 100);

      expect(result).toEqual({ success: true });
      expect(fleetService.getHostsByLabel).toHaveBeenCalledWith({
        labelId: 42,
        ownerId: 'mem_1',
      });
      expect(fleetService.removeHostById).toHaveBeenCalledWith(100);
    });

    it('should throw NotFoundException when host not found for member', async () => {
      const member = {
        id: 'mem_1',
        fleetDmLabelId: 42,
        user: { name: 'Alice' },
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        member,
      );
      mockFleetService.getHostsByLabel.mockResolvedValue({
        hosts: [{ id: 100 }],
      });

      await expect(
        service.removeHostById('mem_1', 'org_123', 999),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when member has no fleet label', async () => {
      const member = {
        id: 'mem_1',
        fleetDmLabelId: null,
        user: { name: 'Alice' },
      };

      (MemberValidator.validateOrganization as jest.Mock).mockResolvedValue(
        undefined,
      );
      (MemberQueries.findByIdInOrganization as jest.Mock).mockResolvedValue(
        member,
      );

      await expect(
        service.removeHostById('mem_1', 'org_123', 100),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('updateEmailPreferences', () => {
    it('should update preferences and set unsubscribed to false when any enabled', async () => {
      const prefs = {
        policyNotifications: true,
        taskReminders: false,
        weeklyTaskDigest: true,
        unassignedItemsNotifications: false,
        taskMentions: true,
        taskAssignments: true,
      };

      (db.user.update as jest.Mock).mockResolvedValue({});

      const result = await service.updateEmailPreferences('usr_1', prefs);

      expect(result).toEqual({ success: true });
      expect(db.user.update).toHaveBeenCalledWith({
        where: { id: 'usr_1' },
        data: {
          emailPreferences: prefs,
          emailNotificationsUnsubscribed: false,
        },
      });
    });

    it('should set unsubscribed to true when all preferences disabled', async () => {
      const prefs = {
        policyNotifications: false,
        taskReminders: false,
        weeklyTaskDigest: false,
        unassignedItemsNotifications: false,
        taskMentions: false,
        taskAssignments: false,
      };

      (db.user.update as jest.Mock).mockResolvedValue({});

      await service.updateEmailPreferences('usr_1', prefs);

      expect(db.user.update).toHaveBeenCalledWith({
        where: { id: 'usr_1' },
        data: {
          emailPreferences: prefs,
          emailNotificationsUnsubscribed: true,
        },
      });
    });
  });
});

import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { ActingUserResolver } from '../auth/acting-user.service';
import type { AuthContext, AuthenticatedRequest } from '../auth/types';
import { PoliciesController } from './policies.controller';
import { PoliciesService } from './policies.service';

jest.mock('../auth/auth.server', () => ({
  auth: {
    api: {
      getSession: jest.fn(),
    },
  },
}));

jest.mock('@trycompai/auth', () => ({
  statement: {
    policy: ['create', 'read', 'update', 'delete'],
    control: ['create', 'read', 'update', 'delete'],
  },
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

jest.mock('@db', () => ({
  db: {
    policy: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    control: {
      findMany: jest.fn(),
    },
    member: {
      findFirst: jest.fn(),
    },
    frameworkInstance: {
      findMany: jest.fn(),
    },
    context: {
      findMany: jest.fn(),
    },
    policyVersion: {
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    frameworkControlPolicyLink: {
      deleteMany: jest.fn(),
    },
    $transaction: jest.fn(),
  },
  Frequency: {
    monthly: 'monthly',
    quarterly: 'quarterly',
    yearly: 'yearly',
  },
  PolicyStatus: {
    draft: 'draft',
    published: 'published',
  },
  BackgroundCheckStatus: {
    pending: 'pending',
    in_progress: 'in_progress',
    completed: 'completed',
    completed_with_flags: 'completed_with_flags',
    failed: 'failed',
  },
  FindingType: {
    soc2: 'soc2',
    iso27001: 'iso27001',
    hipaa: 'hipaa',
    gdpr: 'gdpr',
    nist: 'nist',
  },
  FindingStatus: {
    open: 'open',
    closed: 'closed',
  },
  PhaseCompletionType: {},
  TimelinePhaseStatus: {},
  TimelineStatus: {},
}));

jest.mock('@trigger.dev/sdk', () => ({
  auth: { createPublicToken: jest.fn() },
  tasks: { trigger: jest.fn() },
}));

jest.mock('@ai-sdk/openai', () => ({
  openai: jest.fn(),
}));

jest.mock('ai', () => ({
  streamText: jest.fn(),
  convertToModelMessages: jest.fn(),
}));

describe('PoliciesController', () => {
  let controller: PoliciesController;
  let policiesService: jest.Mocked<PoliciesService>;
  let actingUser: jest.Mocked<ActingUserResolver>;

  const mockPoliciesService = {
    findAll: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    updateById: jest.fn(),
    deleteById: jest.fn(),
    publishAll: jest.fn(),
    downloadAllPoliciesPdf: jest.fn(),
    getVersions: jest.fn(),
    getVersionById: jest.fn(),
    createVersion: jest.fn(),
    updateVersionContent: jest.fn(),
    deleteVersion: jest.fn(),
    publishVersion: jest.fn(),
    setActiveVersion: jest.fn(),
    submitForApproval: jest.fn(),
    acceptChanges: jest.fn(),
    denyChanges: jest.fn(),
  };

  const mockActingUser = {
    resolve: jest.fn(),
  };

  const mockGuard = { canActivate: jest.fn().mockReturnValue(true) };

  function sessionReq(): AuthenticatedRequest {
    return {
      userId: 'usr_123',
      organizationId: 'org_123',
      authType: 'session',
      isApiKey: false,
      isServiceToken: false,
    } as unknown as AuthenticatedRequest;
  }

  function apiKeyReq(): AuthenticatedRequest {
    return {
      userId: undefined,
      organizationId: 'org_123',
      authType: 'api-key',
      isApiKey: true,
      isServiceToken: false,
      apiKeyId: 'apk_1',
      apiKeyName: 'CI Pipeline',
    } as unknown as AuthenticatedRequest;
  }

  const mockAuthContext: AuthContext = {
    organizationId: 'org_123',
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userId: 'usr_123',
    userEmail: 'test@example.com',
    userRoles: ['admin'],
  };

  const orgId = 'org_123';

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PoliciesController],
      providers: [
        { provide: PoliciesService, useValue: mockPoliciesService },
        { provide: ActingUserResolver, useValue: mockActingUser },
      ],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue(mockGuard)
      .overrideGuard(PermissionGuard)
      .useValue(mockGuard)
      .compile();

    controller = module.get<PoliciesController>(PoliciesController);
    policiesService = module.get(PoliciesService);
    actingUser = module.get(ActingUserResolver) as jest.Mocked<ActingUserResolver>;

    jest.clearAllMocks();
  });

  describe('getAllPolicies', () => {
    it('should call policiesService.findAll and return wrapped response', async () => {
      const mockPolicies = [{ id: 'pol_1', name: 'Policy 1' }];
      mockPoliciesService.findAll.mockResolvedValue(mockPolicies);

      const result = await controller.getAllPolicies(orgId, mockAuthContext);

      expect(policiesService.findAll).toHaveBeenCalledWith({
        organizationId: orgId,
        excludeContent: false,
        includeArchived: false,
      });
      expect(result).toEqual({
        data: mockPolicies,
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });

    it('should pass excludeContent=true to service when query param is "true"', async () => {
      mockPoliciesService.findAll.mockResolvedValue([]);

      await controller.getAllPolicies(orgId, mockAuthContext, 'true');

      expect(policiesService.findAll).toHaveBeenCalledWith({
        organizationId: orgId,
        excludeContent: true,
        includeArchived: false,
      });
    });

    it('should treat any non-"true" excludeContent value as false', async () => {
      mockPoliciesService.findAll.mockResolvedValue([]);

      await controller.getAllPolicies(orgId, mockAuthContext, 'false');

      expect(policiesService.findAll).toHaveBeenCalledWith({
        organizationId: orgId,
        excludeContent: false,
        includeArchived: false,
      });
    });

    it('should pass includeArchived=true to service when query param is "true"', async () => {
      mockPoliciesService.findAll.mockResolvedValue([]);

      await controller.getAllPolicies(orgId, mockAuthContext, undefined, 'true');

      expect(policiesService.findAll).toHaveBeenCalledWith({
        organizationId: orgId,
        excludeContent: false,
        includeArchived: true,
      });
    });

    it('should omit authenticatedUser when userId is not present', async () => {
      const noUserContext: AuthContext = {
        ...mockAuthContext,
        userId: undefined,
        userEmail: undefined,
      };
      mockPoliciesService.findAll.mockResolvedValue([]);

      const result = await controller.getAllPolicies(orgId, noUserContext);

      expect(result).toEqual({
        data: [],
        authType: 'session',
      });
      expect(result).not.toHaveProperty('authenticatedUser');
    });
  });

  describe('publishAllPolicies', () => {
    it('should call policiesService.publishAll with the resolved acting user', async () => {
      const mockResult = { count: 3 };
      mockPoliciesService.publishAll.mockResolvedValue(mockResult);
      actingUser.resolve.mockResolvedValueOnce({
        userId: 'usr_123',
        source: 'session',
      });

      const result = await controller.publishAllPolicies(
        orgId,
        mockAuthContext,
        sessionReq(),
      );

      expect(policiesService.publishAll).toHaveBeenCalledWith(
        orgId,
        'usr_123',
        undefined,
      );
      expect(result).toEqual({
        count: 3,
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });

    it('attributes bulk publish to the resolved user/member for API-key callers', async () => {
      // Regression: API-key callers have no authContext.userId, so the
      // per-policy audit rows used to be dropped. The controller must resolve
      // the acting user (key creator / org owner) and pass it to the service.
      const mockResult = { count: 2 };
      mockPoliciesService.publishAll.mockResolvedValue(mockResult);
      actingUser.resolve.mockResolvedValueOnce({
        userId: 'usr_owner',
        memberId: 'mem_owner',
        source: 'org-owner-fallback',
        callerLabel: 'via API key "CI Pipeline"',
      });

      const apiKeyAuthContext: AuthContext = {
        ...mockAuthContext,
        userId: undefined,
        userEmail: undefined,
        authType: 'api-key',
        isApiKey: true,
      };

      await controller.publishAllPolicies(orgId, apiKeyAuthContext, apiKeyReq());

      expect(actingUser.resolve).toHaveBeenCalledWith(
        expect.objectContaining({ isApiKey: true }),
        orgId,
      );
      expect(policiesService.publishAll).toHaveBeenCalledWith(
        orgId,
        'usr_owner',
        'mem_owner',
      );
    });
  });

  describe('downloadAllPolicies', () => {
    it('should call policiesService.downloadAllPoliciesPdf', async () => {
      const mockResult = { url: 'https://s3.example.com/bundle.pdf' };
      mockPoliciesService.downloadAllPoliciesPdf.mockResolvedValue(mockResult);

      const result = await controller.downloadAllPolicies(
        orgId,
        mockAuthContext,
        undefined,
      );

      expect(policiesService.downloadAllPoliciesPdf).toHaveBeenCalledWith(
        orgId,
        undefined,
      );
      expect(result).toEqual({
        url: 'https://s3.example.com/bundle.pdf',
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });

    it('parses comma-separated policyIds and passes an array to the service', async () => {
      const mockResult = { downloadUrl: 'https://s3/signed', name: 'all-policies', policyCount: 2 };
      mockPoliciesService.downloadAllPoliciesPdf.mockResolvedValue(mockResult);

      await controller.downloadAllPolicies(
        orgId,
        mockAuthContext,
        'p1, p2 ,p3',
      );

      expect(policiesService.downloadAllPoliciesPdf).toHaveBeenCalledWith(
        orgId,
        ['p1', 'p2', 'p3'],
      );
    });

    it('dedupes policyIds and strips empty entries', async () => {
      const mockResult = { downloadUrl: 'https://s3/signed', name: 'all-policies', policyCount: 1 };
      mockPoliciesService.downloadAllPoliciesPdf.mockResolvedValue(mockResult);

      await controller.downloadAllPolicies(
        orgId,
        mockAuthContext,
        'p1,,p1,p2,',
      );

      expect(policiesService.downloadAllPoliciesPdf).toHaveBeenCalledWith(
        orgId,
        ['p1', 'p2'],
      );
    });

    it('passes undefined when policyIds query is missing', async () => {
      const mockResult = { downloadUrl: 'https://s3/signed', name: 'all-policies', policyCount: 10 };
      mockPoliciesService.downloadAllPoliciesPdf.mockResolvedValue(mockResult);

      await controller.downloadAllPolicies(
        orgId,
        mockAuthContext,
        undefined,
      );

      expect(policiesService.downloadAllPoliciesPdf).toHaveBeenCalledWith(
        orgId,
        undefined,
      );
    });

    it('passes undefined when policyIds query is an empty string', async () => {
      const mockResult = { downloadUrl: 'https://s3/signed', name: 'all-policies', policyCount: 10 };
      mockPoliciesService.downloadAllPoliciesPdf.mockResolvedValue(mockResult);

      await controller.downloadAllPolicies(
        orgId,
        mockAuthContext,
        '',
      );

      expect(policiesService.downloadAllPoliciesPdf).toHaveBeenCalledWith(
        orgId,
        undefined,
      );
    });

    it('handles repeated-key array form (policyIds=a&policyIds=b)', async () => {
      const mockResult = { downloadUrl: 'https://s3/signed', name: 'all-policies', policyCount: 2 };
      mockPoliciesService.downloadAllPoliciesPdf.mockResolvedValue(mockResult);

      await controller.downloadAllPolicies(
        orgId,
        mockAuthContext,
        ['p1', 'p2'],
      );

      expect(policiesService.downloadAllPoliciesPdf).toHaveBeenCalledWith(
        orgId,
        ['p1', 'p2'],
      );
    });

    it('handles mixed array form where each value itself contains commas', async () => {
      const mockResult = { downloadUrl: 'https://s3/signed', name: 'all-policies', policyCount: 3 };
      mockPoliciesService.downloadAllPoliciesPdf.mockResolvedValue(mockResult);

      await controller.downloadAllPolicies(
        orgId,
        mockAuthContext,
        ['p1,p2', 'p3'],
      );

      expect(policiesService.downloadAllPoliciesPdf).toHaveBeenCalledWith(
        orgId,
        ['p1', 'p2', 'p3'],
      );
    });
  });

  describe('getPolicy', () => {
    it('should call policiesService.findById with id and orgId', async () => {
      const mockPolicy = { id: 'pol_1', name: 'Test Policy' };
      mockPoliciesService.findById.mockResolvedValue(mockPolicy);

      const result = await controller.getPolicy(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(policiesService.findById).toHaveBeenCalledWith('pol_1', orgId);
      expect(result).toEqual({
        id: 'pol_1',
        name: 'Test Policy',
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });
  });

  describe('createPolicy', () => {
    it('should call policiesService.create with orgId and createData', async () => {
      const createData = { name: 'New Policy' };
      const mockPolicy = { id: 'pol_2', name: 'New Policy' };
      mockPoliciesService.create.mockResolvedValue(mockPolicy);

      const result = await controller.createPolicy(
        createData as never,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.create).toHaveBeenCalledWith(orgId, createData);
      expect(result).toEqual({
        id: 'pol_2',
        name: 'New Policy',
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });
  });

  describe('updatePolicy', () => {
    it('should call policiesService.updateById with correct params', async () => {
      const updateData = { name: 'Updated Policy' };
      const mockPolicy = { id: 'pol_1', name: 'Updated Policy' };
      mockPoliciesService.updateById.mockResolvedValue(mockPolicy);

      const result = await controller.updatePolicy(
        'pol_1',
        updateData as never,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.updateById).toHaveBeenCalledWith(
        'pol_1',
        orgId,
        updateData,
      );
      expect(result).toEqual({
        id: 'pol_1',
        name: 'Updated Policy',
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });
  });

  describe('deletePolicy', () => {
    it('should call policiesService.deleteById with correct params', async () => {
      const mockResult = { deleted: true };
      mockPoliciesService.deleteById.mockResolvedValue(mockResult);

      const result = await controller.deletePolicy(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(policiesService.deleteById).toHaveBeenCalledWith('pol_1', orgId);
      expect(result).toEqual({
        deleted: true,
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });
  });

  describe('getPolicyControls', () => {
    it('returns mapped and all controls with framework names derived from requirementsMapped', async () => {
      const { db } = require('@db');
      const mappedControls = [
        {
          id: 'ctrl_1',
          name: 'Control 1',
          description: 'desc',
          requirementsMapped: [
            {
              frameworkInstance: {
                id: 'fi_1',
                framework: { id: 'fw_soc2', name: 'SOC 2' },
                customFramework: null,
              },
            },
            {
              frameworkInstance: {
                id: 'fi_2',
                framework: null,
                customFramework: { id: 'cfw_1', name: 'Internal Policy' },
              },
            },
          ],
        },
      ];
      const allControls = [
        ...mappedControls,
        {
          id: 'ctrl_2',
          name: 'Control 2',
          description: 'desc2',
          requirementsMapped: [],
        },
      ];
      db.policy.findFirst.mockResolvedValue({
        id: 'pol_1',
        controls: mappedControls,
      });
      db.control.findMany.mockResolvedValue(allControls);

      const result = await controller.getPolicyControls(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(result.mappedControls).toEqual([
        {
          id: 'ctrl_1',
          name: 'Control 1',
          description: 'desc',
          frameworks: [
            { id: 'fw_soc2', name: 'SOC 2' },
            { id: 'cfw_1', name: 'Internal Policy' },
          ],
        },
      ]);
      expect(result.allControls).toEqual([
        {
          id: 'ctrl_1',
          name: 'Control 1',
          description: 'desc',
          frameworks: [
            { id: 'fw_soc2', name: 'SOC 2' },
            { id: 'cfw_1', name: 'Internal Policy' },
          ],
        },
        {
          id: 'ctrl_2',
          name: 'Control 2',
          description: 'desc2',
          frameworks: [],
        },
      ]);
      expect(result.authType).toBe('session');
    });

    it('dedupes frameworks when the same FrameworkInstance is reachable via multiple RequirementMaps', async () => {
      const { db } = require('@db');
      const controls = [
        {
          id: 'ctrl_1',
          name: 'Control 1',
          description: 'desc',
          requirementsMapped: [
            {
              frameworkInstance: {
                id: 'fi_1',
                framework: { id: 'fw_soc2', name: 'SOC 2' },
                customFramework: null,
              },
            },
            {
              frameworkInstance: {
                id: 'fi_1',
                framework: { id: 'fw_soc2', name: 'SOC 2' },
                customFramework: null,
              },
            },
          ],
        },
      ];
      db.policy.findFirst.mockResolvedValue({
        id: 'pol_1',
        controls,
      });
      db.control.findMany.mockResolvedValue(controls);

      const result = await controller.getPolicyControls(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(result.mappedControls[0].frameworks).toEqual([
        { id: 'fw_soc2', name: 'SOC 2' },
      ]);
    });

    it('returns empty mappedControls when policy is not found', async () => {
      const { db } = require('@db');
      db.policy.findFirst.mockResolvedValue(null);
      db.control.findMany.mockResolvedValue([]);

      const result = await controller.getPolicyControls(
        'pol_999',
        orgId,
        mockAuthContext,
      );

      expect(result.mappedControls).toEqual([]);
    });

    it('includes controls linked per framework instance, without duplicates', async () => {
      const { db } = require('@db');
      const control = (id: string) => ({
        id,
        name: id,
        description: null,
        requirementsMapped: [],
      });
      db.policy.findFirst.mockResolvedValue({
        id: 'pol_1',
        controls: [control('ctrl_1')],
        frameworkControlLinks: [
          { control: control('ctrl_1') },
          { control: control('ctrl_2') },
          { control: control('ctrl_2') },
        ],
      });
      db.control.findMany.mockResolvedValue([]);

      const result = await controller.getPolicyControls(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(result.mappedControls.map((c) => c.id)).toEqual([
        'ctrl_1',
        'ctrl_2',
      ]);
    });

    it('lists tasks of framework-linked controls as evidence', async () => {
      const { db } = require('@db');
      db.policy.findFirst.mockResolvedValue({
        id: 'pol_1',
        controls: [],
        frameworkControlLinks: [
          { control: { id: 'ctrl_2', name: 'B', tasks: [{ id: 'tsk_2' }] } },
          { control: { id: 'ctrl_1', name: 'A', tasks: [{ id: 'tsk_1' }] } },
        ],
      });

      const result = await controller.getPolicyEvidenceTasks(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(result.data.map((d) => d.control.id)).toEqual([
        'ctrl_1',
        'ctrl_2',
      ]);
      expect(result.count).toBe(2);
    });

    it('scopes the requirementsMapped query to the caller organization', async () => {
      const { db } = require('@db');
      db.policy.findFirst.mockResolvedValue({ id: 'pol_1', controls: [] });
      db.control.findMany.mockResolvedValue([]);

      await controller.getPolicyControls('pol_1', orgId, mockAuthContext);

      expect(db.policy.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pol_1', organizationId: orgId, archivedAt: null },
          select: expect.objectContaining({
            controls: expect.objectContaining({
              where: { archivedAt: null, organizationId: orgId },
              select: expect.objectContaining({
                requirementsMapped: expect.objectContaining({
                  where: {
                    archivedAt: null,
                    frameworkInstance: { organizationId: orgId },
                  },
                }),
              }),
            }),
          }),
        }),
      );
    });
  });

  describe('addPolicyControls', () => {
    it('should connect controls to policy and return success', async () => {
      const { db } = require('@db');
      db.policy.update.mockResolvedValue({});
      db.control.findMany.mockResolvedValue([{ id: 'ctrl_1' }, { id: 'ctrl_2' }]);

      const result = await controller.addPolicyControls(
        'pol_1',
        { controlIds: ['ctrl_1', 'ctrl_2'] },
        orgId,
        mockAuthContext,
      );

      expect(db.control.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['ctrl_1', 'ctrl_2'] },
          organizationId: orgId,
          archivedAt: null,
        },
        select: { id: true },
      });
      expect(db.policy.update).toHaveBeenCalledWith({
        where: { id: 'pol_1', organizationId: orgId },
        data: {
          controls: {
            connect: [{ id: 'ctrl_1' }, { id: 'ctrl_2' }],
          },
        },
      });
      expect(result.success).toBe(true);
    });

    it('rejects a control id of another organization without connecting', async () => {
      const { db } = require('@db');
      db.policy.update.mockReset();
      db.control.findMany.mockResolvedValue([{ id: 'ctrl_1' }]);

      await expect(
        controller.addPolicyControls(
          'pol_1',
          { controlIds: ['ctrl_1', 'ctrl_foreign'] },
          orgId,
          mockAuthContext,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(db.policy.update).not.toHaveBeenCalled();
    });

    it('rejects a body without a control id list', async () => {
      const { db } = require('@db');
      db.policy.update.mockReset();

      await expect(
        controller.addPolicyControls(
          'pol_1',
          { controlIds: 'ctrl_1' as unknown as string[] },
          orgId,
          mockAuthContext,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(db.policy.update).not.toHaveBeenCalled();
    });
  });

  describe('removePolicyControl', () => {
    it('disconnects the control and severs framework join rows even with NO implicit m2m link (CS-780 join-only case)', async () => {
      // A framework-scoped link (LinkPolicySheet on a framework control page) creates
      // ONLY a FrameworkControlPolicyLink — no implicit m2m row. Unlinking must still
      // sever the join row, or the policy keeps showing against the control. The delete
      // must fire unconditionally (not gated on an m2m link existing).
      const { db } = require('@db');
      db.policy.update.mockResolvedValue({});
      db.frameworkControlPolicyLink.deleteMany.mockResolvedValue({ count: 1 });
      db.$transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          policy: {
            update: db.policy.update,
          },
          frameworkControlPolicyLink: {
            deleteMany: db.frameworkControlPolicyLink.deleteMany,
          },
        }),
      );

      const result = await controller.removePolicyControl(
        'pol_1',
        'ctrl_1',
        orgId,
        mockAuthContext,
      );

      expect(db.policy.update).toHaveBeenCalledWith({
        where: { id: 'pol_1', organizationId: orgId },
        data: {
          controls: {
            disconnect: { id: 'ctrl_1' },
          },
        },
      });
      expect(db.frameworkControlPolicyLink.deleteMany).toHaveBeenCalledWith({
        where: {
          controlId: 'ctrl_1',
          policyId: 'pol_1',
          frameworkInstance: { organizationId: orgId },
        },
      });
      expect(result.success).toBe(true);
    });

    it('deletes framework links for ALL framework instances (platform + custom), not just custom (CS-780)', async () => {
      // Regression: the control<->policy join row on a PLATFORM framework
      // instance lives in FrameworkControlPolicyLink, which the platform
      // framework/control detail pages read directly. Restricting the delete to
      // custom frameworks (customFrameworkId: { not: null }) left the policy
      // still showing against the control after it was unlinked.
      const { db } = require('@db');
      db.policy.findUnique.mockResolvedValue({ controls: [{ id: 'ctrl_1' }] });
      db.policy.update.mockResolvedValue({});
      db.frameworkControlPolicyLink.deleteMany.mockResolvedValue({ count: 1 });
      db.$transaction.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            policy: {
              findUnique: db.policy.findUnique,
              update: db.policy.update,
            },
            frameworkControlPolicyLink: {
              deleteMany: db.frameworkControlPolicyLink.deleteMany,
            },
          }),
      );

      await controller.removePolicyControl(
        'pol_1',
        'ctrl_1',
        orgId,
        mockAuthContext,
      );

      expect(db.frameworkControlPolicyLink.deleteMany).toHaveBeenCalledWith({
        where: {
          controlId: 'ctrl_1',
          policyId: 'pol_1',
          frameworkInstance: { organizationId: orgId },
        },
      });
    });
  });

  describe('getPolicyVersions', () => {
    it('should call policiesService.getVersions with correct params', async () => {
      const mockVersions = [{ id: 'ver_1', version: 1 }];
      mockPoliciesService.getVersions.mockResolvedValue(mockVersions);

      const result = await controller.getPolicyVersions(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(policiesService.getVersions).toHaveBeenCalledWith('pol_1', orgId);
      expect(result).toEqual({
        data: mockVersions,
        authType: 'session',
        authenticatedUser: { id: 'usr_123', email: 'test@example.com' },
      });
    });
  });

  describe('getPolicyVersionById', () => {
    it('should call policiesService.getVersionById with correct params', async () => {
      const mockVersion = { id: 'ver_1', version: 1, content: [] };
      mockPoliciesService.getVersionById.mockResolvedValue(mockVersion);

      const result = await controller.getPolicyVersionById(
        'pol_1',
        'ver_1',
        orgId,
        mockAuthContext,
      );

      expect(policiesService.getVersionById).toHaveBeenCalledWith(
        'pol_1',
        'ver_1',
        orgId,
      );
      expect(result.data).toEqual(mockVersion);
    });
  });

  describe('createPolicyVersion', () => {
    it('should call policiesService.createVersion with correct params', async () => {
      const body = { content: [{ type: 'paragraph' }] };
      const mockVersion = { id: 'ver_2', version: 2 };
      mockPoliciesService.createVersion.mockResolvedValue(mockVersion);

      const result = await controller.createPolicyVersion(
        'pol_1',
        body as never,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.createVersion).toHaveBeenCalledWith(
        'pol_1',
        orgId,
        body,
        'usr_123',
      );
      expect(result.data).toEqual(mockVersion);
    });
  });

  describe('updateVersionContent', () => {
    it('should call policiesService.updateVersionContent using req.body', async () => {
      const mockData = { id: 'ver_1', content: [{ type: 'paragraph' }] };
      mockPoliciesService.updateVersionContent.mockResolvedValue(mockData);
      const req = { body: { content: [{ type: 'paragraph' }] } };

      const result = await controller.updateVersionContent(
        'pol_1',
        'ver_1',
        req,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.updateVersionContent).toHaveBeenCalledWith(
        'pol_1',
        'ver_1',
        orgId,
        { content: [{ type: 'paragraph' }] },
      );
      expect(result.data).toEqual(mockData);
    });

    it('should default to empty array when content is not provided', async () => {
      mockPoliciesService.updateVersionContent.mockResolvedValue({});
      const req = { body: {} };

      await controller.updateVersionContent(
        'pol_1',
        'ver_1',
        req,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.updateVersionContent).toHaveBeenCalledWith(
        'pol_1',
        'ver_1',
        orgId,
        { content: [] },
      );
    });
  });

  describe('deletePolicyVersion', () => {
    it('should call policiesService.deleteVersion with correct params', async () => {
      const mockResult = { deleted: true };
      mockPoliciesService.deleteVersion.mockResolvedValue(mockResult);

      const result = await controller.deletePolicyVersion(
        'pol_1',
        'ver_1',
        orgId,
        mockAuthContext,
      );

      expect(policiesService.deleteVersion).toHaveBeenCalledWith(
        'pol_1',
        'ver_1',
        orgId,
      );
      expect(result.data).toEqual(mockResult);
    });
  });

  describe('publishPolicyVersion', () => {
    it('should call policiesService.publishVersion with correct params', async () => {
      const body = { versionId: 'ver_1' };
      const mockResult = { published: true };
      mockPoliciesService.publishVersion.mockResolvedValue(mockResult);

      const result = await controller.publishPolicyVersion(
        'pol_1',
        body as never,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.publishVersion).toHaveBeenCalledWith(
        'pol_1',
        orgId,
        body,
        'usr_123',
      );
      expect(result.data).toEqual(mockResult);
    });
  });

  describe('setActivePolicyVersion', () => {
    it('should call policiesService.setActiveVersion with correct params', async () => {
      const mockResult = { activated: true };
      mockPoliciesService.setActiveVersion.mockResolvedValue(mockResult);

      const result = await controller.setActivePolicyVersion(
        'pol_1',
        'ver_1',
        orgId,
        mockAuthContext,
      );

      expect(policiesService.setActiveVersion).toHaveBeenCalledWith(
        'pol_1',
        'ver_1',
        orgId,
      );
      expect(result.data).toEqual(mockResult);
    });
  });

  describe('submitVersionForApproval', () => {
    it('should call policiesService.submitForApproval with correct params', async () => {
      const body = { approverId: 'mem_123' };
      const mockResult = { submitted: true };
      mockPoliciesService.submitForApproval.mockResolvedValue(mockResult);

      const result = await controller.submitVersionForApproval(
        'pol_1',
        'ver_1',
        body as never,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.submitForApproval).toHaveBeenCalledWith(
        'pol_1',
        'ver_1',
        orgId,
        body,
      );
      expect(result.data).toEqual(mockResult);
    });
  });

  describe('acceptPolicyChanges', () => {
    it('should call policiesService.acceptChanges with correct params', async () => {
      const body = { approverId: 'mem_123', comment: 'Looks good' };
      const mockResult = { accepted: true };
      mockPoliciesService.acceptChanges.mockResolvedValue(mockResult);

      const result = await controller.acceptPolicyChanges(
        'pol_1',
        body,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.acceptChanges).toHaveBeenCalledWith(
        'pol_1',
        orgId,
        body,
        'usr_123',
      );
      expect(result.data).toEqual(mockResult);
    });
  });

  describe('denyPolicyChanges', () => {
    it('should call policiesService.denyChanges with correct params', async () => {
      const body = { approverId: 'mem_123', comment: 'Needs revision' };
      const mockResult = { denied: true };
      mockPoliciesService.denyChanges.mockResolvedValue(mockResult);

      const result = await controller.denyPolicyChanges(
        'pol_1',
        body,
        orgId,
        mockAuthContext,
      );

      expect(policiesService.denyChanges).toHaveBeenCalledWith(
        'pol_1',
        orgId,
        body,
      );
      expect(result.data).toEqual(mockResult);
    });
  });

  describe('getPolicyEvidenceTasks', () => {
    it('returns tasks grouped by control, excluding archived tasks', async () => {
      const { db } = require('@db');
      db.policy.findFirst.mockResolvedValue({
        id: 'pol_1',
        controls: [
          {
            id: 'ctl_1',
            name: 'Access Controls',
            tasks: [
              {
                id: 'tsk_1',
                title: 'Enable 2FA',
                status: 'in_progress',
                frequency: 'monthly',
                department: 'it',
                automationStatus: 'MANUAL',
                assigneeId: 'mem_1',
              },
            ],
          },
          {
            id: 'ctl_2',
            name: 'Monitoring',
            tasks: [],
          },
        ],
      });

      const result = await controller.getPolicyEvidenceTasks(
        'pol_1',
        orgId,
        mockAuthContext,
      );

      expect(db.policy.findFirst).toHaveBeenCalledWith({
        where: { id: 'pol_1', organizationId: orgId, archivedAt: null },
        select: expect.objectContaining({
          id: true,
          controls: expect.objectContaining({
            where: { archivedAt: null, organizationId: orgId },
            select: expect.objectContaining({
              tasks: expect.objectContaining({
                where: { archivedAt: null, organizationId: orgId },
              }),
            }),
          }),
        }),
      });
      expect(result.data).toEqual([
        {
          control: { id: 'ctl_1', name: 'Access Controls' },
          tasks: [
            {
              id: 'tsk_1',
              title: 'Enable 2FA',
              status: 'in_progress',
              frequency: 'monthly',
              department: 'it',
              automationStatus: 'MANUAL',
              assigneeId: 'mem_1',
            },
          ],
        },
        {
          control: { id: 'ctl_2', name: 'Monitoring' },
          tasks: [],
        },
      ]);
      expect(result.count).toBe(1);
      expect(result.authType).toBe('session');
    });

    it('throws NotFoundException when policy is not in caller org', async () => {
      const { db } = require('@db');
      db.policy.findFirst.mockResolvedValue(null);

      await expect(
        controller.getPolicyEvidenceTasks('pol_404', orgId, mockAuthContext),
      ).rejects.toThrow('Policy not found');
    });
  });

  describe('getPolicyControls permissions', () => {
    it('requires control:read in addition to policy:read', () => {
      const required = Reflect.getMetadata(
        'required_permissions',
        PoliciesController.prototype.getPolicyControls,
      );
      expect(required).toEqual([
        { resource: 'policy', actions: ['read'] },
        { resource: 'control', actions: ['read'] },
      ]);
    });
  });
});

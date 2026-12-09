import { Test, TestingModule } from '@nestjs/testing';
import { AuditLogController } from './audit-log.controller';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import type { AuthContext as AuthContextType } from '../auth/types';

jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));

jest.mock('@trycompai/auth', () => ({
  statement: {
    app: ['read'],
  },
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: { app: ['read'], organization: ['read', 'update'] },
    auditor: { app: ['read'], organization: ['read'] },
  },
}));

const mockFindMany = jest.fn();
const mockCount = jest.fn();
jest.mock('@db', () => ({
  db: {
    auditLog: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      count: (...args: unknown[]) => mockCount(...args),
    },
  },
  Prisma: {},
}));

describe('AuditLogController', () => {
  let controller: AuditLogController;

  const mockGuard = { canActivate: jest.fn().mockReturnValue(true) };

  const mockAuthContext: AuthContextType = {
    authType: 'session' as const,
    userId: 'usr_1',
    userEmail: 'user@example.com',
    organizationId: 'org_1',
    memberId: 'mem_1',
    isApiKey: false,
    isPlatformAdmin: false,
    userRoles: ['owner'],
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuditLogController],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue(mockGuard)
      .overrideGuard(PermissionGuard)
      .useValue(mockGuard)
      .compile();

    controller = module.get<AuditLogController>(AuditLogController);

    jest.clearAllMocks();
    mockCount.mockResolvedValue(0);
  });

  describe('getAuditLogs', () => {
    it('should return logs with default take of 50 and the total count', async () => {
      const mockLogs = [{ id: 'log_1' }, { id: 'log_2' }];
      mockFindMany.mockResolvedValue(mockLogs);
      mockCount.mockResolvedValue(137);

      const result = await controller.getAuditLogs('org_1', mockAuthContext);

      expect(result).toEqual({
        data: mockLogs,
        total: 137,
        authType: 'session',
        authenticatedUser: { id: 'usr_1', email: 'user@example.com' },
      });
      expect(mockFindMany).toHaveBeenCalledWith({
        where: { organizationId: 'org_1' },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
              role: true,
            },
          },
          member: { select: { id: true, role: true } },
          organization: { select: { id: true, name: true } },
        },
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
        take: 50,
        skip: 0,
      });
      expect(mockCount).toHaveBeenCalledWith({
        where: { organizationId: 'org_1' },
      });
    });

    it('should skip by the offset parameter', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        undefined,
        '100',
        '200',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 100, skip: 200 }),
      );
    });

    it('should clamp a negative offset to 0', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        undefined,
        undefined,
        '-10',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0 }),
      );
    });

    it('should default offset to 0 for invalid values', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        undefined,
        undefined,
        'invalid',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0 }),
      );
    });

    it('should clamp an oversized offset to the maximum', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        undefined,
        undefined,
        '999999999',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 100_000 }),
      );
    });

    it('should cap the reported total at the reachable maximum', async () => {
      mockFindMany.mockResolvedValue([]);
      mockCount.mockResolvedValue(500_000);

      const result = await controller.getAuditLogs('org_1', mockAuthContext);

      // Beyond the offset cap the window is unreachable, so total must not
      // exceed it — otherwise the client pager loops load-more forever.
      expect(result.total).toBe(100_000);
    });

    it('should count with the same filters as the query', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs('org_1', mockAuthContext, 'vendor,task');

      expect(mockCount).toHaveBeenCalledWith({
        where: {
          organizationId: 'org_1',
          entityType: { in: ['vendor', 'task'] },
        },
      });
    });

    it('should filter by single entityType', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs('org_1', mockAuthContext, 'policy');

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { organizationId: 'org_1', entityType: 'policy' },
        }),
      );
    });

    it('should filter by multiple comma-separated entityTypes', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs('org_1', mockAuthContext, 'risk,task');

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org_1',
            entityType: { in: ['risk', 'task'] },
          },
        }),
      );
    });

    it('should filter by single entityId', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        'ent_1',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { organizationId: 'org_1', entityId: 'ent_1' },
        }),
      );
    });

    it('should filter by multiple comma-separated entityIds', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        'ent_1,ent_2',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org_1',
            entityId: { in: ['ent_1', 'ent_2'] },
          },
        }),
      );
    });

    it('should filter by pathContains', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        'auto_123',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            organizationId: 'org_1',
            data: {
              path: ['path'],
              string_contains: 'auto_123',
            },
          },
        }),
      );
    });

    it('should respect custom take parameter capped at 100', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        undefined,
        '200',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 100 }),
      );
    });

    it('should clamp take to minimum of 1', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        undefined,
        '-5',
      );

      // parseInt('-5') = -5, Math.max(1, -5) = 1
      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 1 }),
      );
    });

    it('should default take to 50 for invalid take values', async () => {
      mockFindMany.mockResolvedValue([]);

      await controller.getAuditLogs(
        'org_1',
        mockAuthContext,
        undefined,
        undefined,
        undefined,
        'invalid',
      );

      expect(mockFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 50 }),
      );
    });

    it('should not include authenticatedUser when userId is absent', async () => {
      mockFindMany.mockResolvedValue([]);

      const authContextNoUser: AuthContextType = {
        authType: 'api-key' as const,
        organizationId: 'org_1',
        isApiKey: true,
        isPlatformAdmin: false,
        userRoles: null,
      };

      const result = await controller.getAuditLogs('org_1', authContextNoUser);

      expect(result).toEqual({
        data: [],
        total: 0,
        authType: 'api-key',
      });
    });
  });

  describe('row content of unreadable resources', () => {
    it('hides the description and payload of rows the caller cannot read', async () => {
      mockFindMany.mockResolvedValue([
        {
          id: 'log_1',
          entityType: 'trust',
          description: 'Access request denied for lead@prospect.example',
          data: {
            method: 'POST',
            resource: 'trust',
            changes: { reason: { previous: null, current: 'Competitor' } },
          },
        },
      ]);

      const result = await controller.getAuditLogs('org_1', {
        ...mockAuthContext,
        userRoles: ['auditor'],
      });

      expect(result.data).toEqual([
        {
          id: 'log_1',
          entityType: 'trust',
          description: null,
          data: { method: 'POST', resource: 'trust' },
        },
      ]);
    });
  });
});

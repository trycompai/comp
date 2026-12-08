import { Test, TestingModule } from '@nestjs/testing';
import { SyncController } from './sync.controller';
import { HybridAuthGuard } from '../../auth/hybrid-auth.guard';
import { PermissionGuard } from '../../auth/permission.guard';
import { ConnectionRepository } from '../repositories/connection.repository';
import { CredentialVaultService } from '../services/credential-vault.service';
import { OAuthCredentialsService } from '../services/oauth-credentials.service';
import { IntegrationSyncLoggerService } from '../services/integration-sync-logger.service';
import { GenericEmployeeSyncService } from '../services/generic-employee-sync.service';
import { GenericDeviceSyncService } from '../services/generic-device-sync.service';
import { DynamicIntegrationRepository } from '../repositories/dynamic-integration.repository';
import { CheckRunRepository } from '../repositories/check-run.repository';
import { OTHER_ORGANIZATION_SKIP_REASON } from '../../people/utils/member-validator';
import { db } from '@db';

jest.mock('@db', () => ({
  db: {
    integrationProvider: { findUnique: jest.fn() },
    user: { findUnique: jest.fn(), create: jest.fn() },
    member: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  },
}));

jest.mock('../../people/utils/cancel-removed-member-invitations', () => ({
  deactivateAndCancelInvitations: jest.fn(
    async ({ deactivate }: { deactivate: () => Promise<unknown> }) =>
      deactivate(),
  ),
}));

jest.mock('../../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));

jest.mock('@trycompai/auth', () => ({
  statement: { integration: ['create', 'read', 'update', 'delete'] },
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

jest.mock('@trycompai/integration-platform', () => {
  const actual = jest.requireActual<
    typeof import('@trycompai/integration-platform')
  >('@trycompai/integration-platform');
  return {
    ...actual,
    getManifest: jest.fn().mockReturnValue({
      auth: { type: 'oauth2', config: { tokenUrl: '', refreshUrl: '' } },
    }),
    TASK_TEMPLATE_INFO: {},
  };
});

const mockFetch = jest.fn();
jest.spyOn(global, 'fetch').mockImplementation(mockFetch);

const mockedDb = db as jest.Mocked<typeof db>;

const orgId = 'org_mine';
const connectionId = 'conn_1';

interface MemberWhere {
  organizationId?: string | { not: string };
  userId?: string;
}

/** userId of a user who is an active member of another organization. */
const OUTSIDER_USER_ID = 'user_outsider';

function setupMemberLookups({
  orgMembers,
}: {
  orgMembers: Array<{ id: string; role: string; email: string }>;
}) {
  (mockedDb.member.findFirst as jest.Mock).mockImplementation(
    async ({ where }: { where: MemberWhere }) => {
      if (typeof where.organizationId === 'object') {
        return where.userId === OUTSIDER_USER_ID ? { id: 'mem_elsewhere' } : null;
      }
      return null;
    },
  );
  (mockedDb.member.findMany as jest.Mock).mockResolvedValue(
    orgMembers.map((m) => ({
      id: m.id,
      role: m.role,
      organizationId: orgId,
      deactivated: false,
      user: { email: m.email },
    })),
  );
  (mockedDb.user.findUnique as jest.Mock).mockImplementation(
    async ({ where }: { where: { email: string } }) =>
      where.email.startsWith('outsider@')
        ? { id: OUTSIDER_USER_ID, email: where.email }
        : null,
  );
  (mockedDb.user.create as jest.Mock).mockImplementation(
    async ({ data }: { data: { email: string } }) => ({
      id: `user_${data.email}`,
      email: data.email,
    }),
  );
}

describe('SyncController - membership consent and privileged roles', () => {
  let controller: SyncController;
  let mockConnectionRepo: jest.Mocked<ConnectionRepository>;
  let mockCredentialVault: jest.Mocked<CredentialVaultService>;

  beforeEach(async () => {
    mockConnectionRepo = {
      findById: jest.fn(),
      findBySlugAndOrg: jest.fn(),
      update: jest.fn(),
    } as unknown as jest.Mocked<ConnectionRepository>;
    mockCredentialVault = {
      getDecryptedCredentials: jest.fn(),
      refreshOAuthTokens: jest.fn(),
    } as unknown as jest.Mocked<CredentialVaultService>;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SyncController],
      providers: [
        { provide: ConnectionRepository, useValue: mockConnectionRepo },
        { provide: CredentialVaultService, useValue: mockCredentialVault },
        { provide: OAuthCredentialsService, useValue: { getCredentials: jest.fn() } },
        { provide: IntegrationSyncLoggerService, useValue: { logSync: jest.fn() } },
        { provide: GenericEmployeeSyncService, useValue: {} },
        { provide: GenericDeviceSyncService, useValue: {} },
        { provide: DynamicIntegrationRepository, useValue: {} },
        { provide: CheckRunRepository, useValue: {} },
      ],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<SyncController>(SyncController);
    jest.clearAllMocks();
  });

  function setupConnection({ slug }: { slug: string }) {
    mockConnectionRepo.findById.mockResolvedValue({
      id: connectionId,
      organizationId: orgId,
      providerId: 'prov_1',
      variables: {},
    } as never);
    (mockedDb.integrationProvider.findUnique as jest.Mock).mockResolvedValue({
      id: 'prov_1',
      slug,
    });
  }

  describe('Rippling', () => {
    function setupRippling({
      workers,
      orgMembers = [],
    }: {
      workers: Array<{ id: string; work_email: string; status: string }>;
      orgMembers?: Array<{ id: string; role: string; email: string }>;
    }) {
      setupConnection({ slug: 'rippling' });
      mockCredentialVault.getDecryptedCredentials.mockResolvedValue({
        access_token: 'tok',
      });
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ results: workers }),
      });
      setupMemberLookups({ orgMembers });
    }

    it('skips an existing user who is active in another organization', async () => {
      setupRippling({
        workers: [
          { id: 'w1', work_email: 'outsider@acme.com', status: 'ACTIVE' },
          { id: 'w2', work_email: 'new@acme.com', status: 'ACTIVE' },
        ],
      });

      const result = await controller.syncRipplingEmployees(orgId, connectionId);

      expect(mockedDb.member.create).toHaveBeenCalledTimes(1);
      expect(mockedDb.member.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user_new@acme.com' }),
      });
      expect(result.details).toContainEqual({
        email: 'outsider@acme.com',
        status: 'skipped',
        reason: OTHER_ORGANIZATION_SKIP_REASON,
      });
    });

    it('never deactivates owners, admins or auditors absent from Rippling', async () => {
      setupRippling({
        workers: [{ id: 'w1', work_email: 'staff@acme.com', status: 'ACTIVE' }],
        orgMembers: [
          { id: 'mem_owner', role: 'owner', email: 'owner@acme.com' },
          { id: 'mem_admin', role: 'employee,admin', email: 'admin@acme.com' },
          { id: 'mem_auditor', role: 'Auditor', email: 'auditor@acme.com' },
          { id: 'mem_emp', role: 'employee', email: 'gone@acme.com' },
        ],
      });

      const result = await controller.syncRipplingEmployees(orgId, connectionId);

      expect(mockedDb.member.update).toHaveBeenCalledTimes(1);
      expect(mockedDb.member.update).toHaveBeenCalledWith({
        where: { id: 'mem_emp' },
        data: { deactivated: true, isActive: false },
      });
      expect(result.deactivated).toBe(1);
    });
  });

  describe('JumpCloud', () => {
    it('skips an existing user who is active in another organization', async () => {
      setupConnection({ slug: 'jumpcloud' });
      mockCredentialVault.getDecryptedCredentials.mockResolvedValue({
        api_key: 'key',
      });
      const jcUser = (id: string, email: string) => ({
        _id: id,
        email,
        username: email.split('@')[0],
        state: 'ACTIVATED',
        activated: true,
        suspended: false,
      });
      mockFetch.mockImplementation(async (url: string) => {
        if (url.includes('/api/systemusers')) {
          return {
            ok: true,
            json: async () => ({
              results: [
                jcUser('u1', 'outsider@acme.com'),
                jcUser('u2', 'new@acme.com'),
              ],
              totalCount: 2,
            }),
          };
        }
        return { ok: false, status: 404, text: async () => '' };
      });
      setupMemberLookups({ orgMembers: [] });

      const result = await controller.syncJumpCloudEmployees(orgId, connectionId);

      expect(mockedDb.member.create).toHaveBeenCalledTimes(1);
      expect(mockedDb.member.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user_new@acme.com' }),
      });
      expect(result.details).toContainEqual(
        expect.objectContaining({
          email: 'outsider@acme.com',
          status: 'skipped',
          reason: OTHER_ORGANIZATION_SKIP_REASON,
        }),
      );
    });
  });
});

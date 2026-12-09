const mockOrgRoleFindMany = jest.fn();

jest.mock('@db', () => ({
  db: {
    organizationRole: {
      findMany: (...args: unknown[]) => mockOrgRoleFindMany(...args),
    },
  },
}));

// The built-in role table, as in packages/auth/src/permissions.ts (better-auth's
// ESM access plugin cannot load under jest).
jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: { framework: ['create', 'read', 'update', 'delete'], app: ['read'] },
    admin: { framework: ['create', 'read', 'update', 'delete'], app: ['read'] },
    auditor: { framework: ['read'], app: ['read'] },
    employee: { policy: ['read'], portal: ['read', 'update'] },
    contractor: { policy: ['read'], portal: ['read', 'update'] },
  },
}));

import type { AuthContext } from '../auth/types';
import { canReadCustomFrameworks } from './custom-framework-access';

function sessionContext(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    organizationId: 'org_1',
    authType: 'session',
    isApiKey: false,
    isServiceToken: false,
    isPlatformAdmin: false,
    userId: 'usr_1',
    userRoles: ['admin'],
    memberId: 'mem_1',
    ...overrides,
  };
}

describe('canReadCustomFrameworks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOrgRoleFindMany.mockResolvedValue([]);
  });

  it.each(['owner', 'admin', 'auditor'])(
    'allows an active member with the %s role',
    async (role) => {
      await expect(
        canReadCustomFrameworks(sessionContext({ userRoles: [role] })),
      ).resolves.toBe(true);
    },
  );

  it.each(['employee', 'contractor'])(
    'refuses an active member with only the %s role',
    async (role) => {
      await expect(
        canReadCustomFrameworks(sessionContext({ userRoles: [role] })),
      ).resolves.toBe(false);
    },
  );

  it('allows a custom role that grants framework:read', async () => {
    mockOrgRoleFindMany.mockResolvedValue([
      { permissions: { framework: ['read'] } },
    ]);
    await expect(
      canReadCustomFrameworks(sessionContext({ userRoles: ['reviewer'] })),
    ).resolves.toBe(true);
    expect(mockOrgRoleFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org_1', name: { in: ['reviewer'] } },
      }),
    );
  });

  it('refuses a custom role without framework:read', async () => {
    mockOrgRoleFindMany.mockResolvedValue([
      { permissions: { policy: ['read'] } },
    ]);
    await expect(
      canReadCustomFrameworks(sessionContext({ userRoles: ['reviewer'] })),
    ).resolves.toBe(false);
  });

  it('refuses a session whose org is not membership-verified (deactivated, inactive or missing member)', async () => {
    await expect(
      canReadCustomFrameworks(
        sessionContext({
          organizationId: '',
          memberId: undefined,
          userRoles: null,
        }),
      ),
    ).resolves.toBe(false);
  });

  it('refuses a session without a member even if an org id is present', async () => {
    await expect(
      canReadCustomFrameworks(sessionContext({ memberId: undefined })),
    ).resolves.toBe(false);
  });

  it('refuses a platform admin who is not a member of the org', async () => {
    await expect(
      canReadCustomFrameworks(
        sessionContext({
          organizationId: '',
          memberId: undefined,
          userRoles: null,
          isPlatformAdmin: true,
        }),
      ),
    ).resolves.toBe(false);
  });

  it('allows an API key with the framework:read scope', async () => {
    await expect(
      canReadCustomFrameworks(
        sessionContext({
          authType: 'api-key',
          isApiKey: true,
          memberId: undefined,
          userRoles: null,
          apiKeyScopes: ['framework:read'],
        }),
      ),
    ).resolves.toBe(true);
  });

  it.each([[['control:read']], [[]], [undefined]])(
    'refuses an API key with scopes %j',
    async (apiKeyScopes) => {
      await expect(
        canReadCustomFrameworks(
          sessionContext({
            authType: 'api-key',
            isApiKey: true,
            memberId: undefined,
            userRoles: null,
            apiKeyScopes,
          }),
        ),
      ).resolves.toBe(false);
    },
  );

  it('refuses a service token without framework:read', async () => {
    await expect(
      canReadCustomFrameworks(
        sessionContext({
          authType: 'service',
          isServiceToken: true,
          serviceName: 'Trust Portal',
          memberId: undefined,
          userRoles: null,
        }),
      ),
    ).resolves.toBe(false);
  });
});

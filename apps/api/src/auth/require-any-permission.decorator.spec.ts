const mockHasPermission = jest.fn();
jest.mock('./auth.server', () => ({
  auth: {
    api: {
      hasPermission: (...args: unknown[]) => mockHasPermission(...args),
    },
  },
}));

jest.mock('@trycompai/auth', () => ({
  RESTRICTED_ROLES: ['employee', 'contractor'],
  PRIVILEGED_ROLES: ['owner', 'admin', 'auditor'],
}));

const mockResolveRolePermissions = jest.fn();
jest.mock('./app-access', () => ({
  resolveRolePermissions: (...args: unknown[]) =>
    mockResolveRolePermissions(...args),
  permissionsGrant: (
    perms: Record<string, string[]>,
    resource: string,
    action: string,
  ) => perms?.[resource]?.includes(action) ?? false,
}));

import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ANY_PERMISSION_KEY,
  PermissionGuard,
  PERMISSIONS_KEY,
} from './permission.guard';
import { RequireAnyPermission } from './require-any-permission.decorator';
import { SERVICE_DEFINITIONS } from './service-token.config';

class Target {
  @RequireAnyPermission(
    { resource: 'control', actions: ['delete'] },
    { resource: 'policy', actions: ['read'] },
  )
  handle(): void {}
}

const handler: unknown = Object.getOwnPropertyDescriptor(
  Target.prototype,
  'handle',
)?.value;

function contextFor(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: {},
        method: 'POST',
        url: '/v1/test',
        organizationId: 'org_1',
        ...request,
      }),
    }),
    getHandler: () => handler,
    getClass: () => Target,
  } as unknown as ExecutionContext;
}

describe('@RequireAnyPermission', () => {
  const guard = new PermissionGuard(new Reflector());

  beforeEach(() => {
    mockHasPermission.mockReset();
    mockResolveRolePermissions.mockReset();
  });

  it('stores the first permission as the @RequirePermission metadata', () => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler as object)).toEqual([
      { resource: 'control', actions: ['delete'] },
    ]);
    expect(Reflect.getMetadata(ANY_PERMISSION_KEY, handler as object)).toEqual([
      { resource: 'control', actions: ['delete'] },
      { resource: 'policy', actions: ['read'] },
    ]);
  });

  it.each([['control:delete'], ['policy:read']])(
    'allows an API key with one of the permissions (%s)',
    async (scope) => {
      await expect(
        guard.canActivate(
          contextFor({ isApiKey: true, apiKeyScopes: [scope] }),
        ),
      ).resolves.toBe(true);
    },
  );

  it('denies an API key with none of the permissions', async () => {
    await expect(
      guard.canActivate(
        contextFor({ isApiKey: true, apiKeyScopes: ['control:read'] }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows a session that has only the alternative permission', async () => {
    mockHasPermission.mockImplementation(
      ({ body }: { body: { permissions: Record<string, string[]> } }) =>
        Promise.resolve({
          success: body.permissions.policy?.includes('read') === true,
        }),
    );
    await expect(
      guard.canActivate(contextFor({ headers: { cookie: 'session=1' } })),
    ).resolves.toBe(true);
  });

  it('denies a session that has none of the permissions', async () => {
    mockHasPermission.mockResolvedValue({ success: false });
    await expect(
      guard.canActivate(contextFor({ headers: { cookie: 'session=1' } })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(mockHasPermission).toHaveBeenCalledTimes(2);
  });

  it('allows an MCP OAuth caller whose roles grant the alternative', async () => {
    mockResolveRolePermissions.mockResolvedValue({ policy: ['read'] });
    await expect(
      guard.canActivate(
        contextFor({ isMcpOAuth: true, userRoles: ['custom'] }),
      ),
    ).resolves.toBe(true);
  });

  it('denies an MCP OAuth caller whose roles grant none', async () => {
    mockResolveRolePermissions.mockResolvedValue({ control: ['read'] });
    await expect(
      guard.canActivate(
        contextFor({ isMcpOAuth: true, userRoles: ['custom'] }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('denies a service token with none of the permissions', async () => {
    await expect(
      guard.canActivate(
        contextFor({
          isServiceToken: true,
          serviceName: SERVICE_DEFINITIONS.portal.name,
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

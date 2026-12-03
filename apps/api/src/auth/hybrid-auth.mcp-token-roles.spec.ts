import { Test, TestingModule } from '@nestjs/testing';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { HybridAuthGuard } from './hybrid-auth.guard';
import { ApiKeyService } from './api-key.service';

// Mock auth.server — only the session resolver the guard uses.
const mockGetSession = jest.fn();
const mockResolveMcpAccessToken = jest.fn();
jest.mock('./auth.server', () => ({
  auth: {
    api: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
    },
  },
}));

jest.mock('./mcp-access-token', () => ({
  readBearerToken: () => 'mcp-access-token',
  resolveMcpAccessToken: (...args: unknown[]) =>
    mockResolveMcpAccessToken(...args),
}));

const mockUserFindUnique = jest.fn();
const mockMemberFindMany = jest.fn();
const mockMcpBindingFindUnique = jest.fn();
const mockOrgRoleFindMany = jest.fn();
jest.mock('@db', () => ({
  db: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
    member: {
      findMany: (...args: unknown[]) => mockMemberFindMany(...args),
    },
    mcpOrgBinding: {
      findUnique: (...args: unknown[]) => mockMcpBindingFindUnique(...args),
    },
    organizationRole: {
      findMany: (...args: unknown[]) => mockOrgRoleFindMany(...args),
    },
  },
}));

// The app-access gate reads BUILT_IN_ROLE_PERMISSIONS to decide which roles
// grant app access. owner/admin/auditor do; employee does not.
jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: { app: ['read'] },
    admin: { app: ['read'] },
    auditor: { app: ['read'] },
    employee: { policy: ['read'], portal: ['read', 'update'] },
    contractor: { policy: ['read'], portal: ['read', 'update'] },
  },
}));

describe('HybridAuthGuard — MCP OAuth roles and app access', () => {
  let guard: HybridAuthGuard;

  const createContext = (
    headers: Record<string, string>,
  ): { context: ExecutionContext; request: Record<string, unknown> } => {
    const request: Record<string, unknown> = { headers };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => jest.fn(),
      getClass: () => jest.fn(),
    } as unknown as ExecutionContext;
    return { context, request };
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HybridAuthGuard,
        {
          provide: ApiKeyService,
          useValue: { extractApiKey: jest.fn(), validateApiKey: jest.fn() },
        },
        Reflector,
      ],
    }).compile();

    guard = module.get<HybridAuthGuard>(HybridAuthGuard);
    const reflector = module.get<Reflector>(Reflector);
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);
    mockGetSession.mockResolvedValue(null);
    mockMcpBindingFindUnique.mockResolvedValue(null);
    mockOrgRoleFindMany.mockResolvedValue([]);
  });

  it('marks platform admins from the user role', async () => {
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_4',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_4',
      email: 'staff@trycomp.ai',
      role: 'admin',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_4',
        role: 'owner',
        department: 'none',
        organizationId: 'org_1',
      },
    ]);

    const { context, request } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.isPlatformAdmin).toBe(true);
  });

  it('lets a platform admin through even with a non-app-access member role', async () => {
    // Platform admin (user.role='admin') who is only an employee in the org —
    // should bypass the app-access gate, consistent with PermissionGuard.
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_pa',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_pa',
      email: 'staff@trycomp.ai',
      role: 'admin',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_pa',
        role: 'employee',
        department: 'none',
        organizationId: 'org_1',
      },
    ]);

    const { context, request } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_1');
    expect(request.isPlatformAdmin).toBe(true);
  });

  it('blocks a Portal-only role (employee) — no app access, no MCP', async () => {
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_e',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_e',
      email: 'employee@acme.com',
      role: 'user',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_e',
        role: 'employee',
        department: 'none',
        organizationId: 'org_1',
      },
    ]);

    const { context, request } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    expect(request.organizationId).toBe('');
  });

  it('allows a custom role that grants app access', async () => {
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_c',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_c',
      email: 'custom@acme.com',
      role: 'user',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_c',
        role: 'Compliance Lead',
        department: 'none',
        organizationId: 'org_1',
      },
    ]);
    // Custom role resolved from organization_role with app access granted.
    mockOrgRoleFindMany.mockResolvedValue([
      { permissions: JSON.stringify({ app: ['read'], control: ['read'] }) },
    ]);

    const { context, request } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_1');
    expect(request.userRoles).toEqual(['Compliance Lead']);
  });

  it('blocks a custom role that lacks app access', async () => {
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_d',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_d',
      email: 'limited@acme.com',
      role: 'user',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_d',
        role: 'Read Only Portal',
        department: 'none',
        organizationId: 'org_1',
      },
    ]);
    mockOrgRoleFindMany.mockResolvedValue([
      { permissions: JSON.stringify({ policy: ['read'], portal: ['read'] }) },
    ]);

    const { context } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

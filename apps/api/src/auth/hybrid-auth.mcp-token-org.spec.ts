import { Test, TestingModule } from '@nestjs/testing';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { HybridAuthGuard } from './hybrid-auth.guard';
import { ApiKeyService } from './api-key.service';
import { SKIP_ORG_CHECK_KEY } from './skip-org-check.decorator';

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

jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: { app: ['read'] },
    admin: { app: ['read'] },
    auditor: { app: ['read'] },
    employee: { policy: ['read'], portal: ['read', 'update'] },
    contractor: { policy: ['read'], portal: ['read', 'update'] },
  },
}));

describe('HybridAuthGuard — MCP OAuth organization binding', () => {
  let guard: HybridAuthGuard;
  let reflector: Reflector;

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
    reflector = module.get<Reflector>(Reflector);
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(false);
    mockGetSession.mockResolvedValue(null);
    mockMcpBindingFindUnique.mockResolvedValue(null);
    mockOrgRoleFindMany.mockResolvedValue([]);
  });

  it('blocks an org-less user even on org-agnostic (skipOrgCheck) endpoints', async () => {
    // skipOrgCheck = true for this request, but the user belongs to no org —
    // a "foreign" user must not be able to use the MCP at all.
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockImplementation((key: unknown) => key === SKIP_ORG_CHECK_KEY);
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_x',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_x',
      email: 'stranger@example.com',
      role: 'user',
    });
    mockMemberFindMany.mockResolvedValue([]); // member of nothing

    const { context } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('multi-org with no saved choice → asks them to pick (no silent tenant)', async () => {
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_5',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_5',
      email: 'consultant@acme.com',
      role: 'user',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_a',
        role: 'admin',
        department: 'none',
        organizationId: 'org_a',
      },
      {
        id: 'mem_b',
        role: 'owner',
        department: 'none',
        organizationId: 'org_b',
      },
    ]);
    mockMcpBindingFindUnique.mockResolvedValue(null);

    const { context, request } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    // 403 (token is valid — user just needs to pick an org), not a 401.
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
    // No tenant must have been bound.
    expect(request.organizationId).toBe('');
  });

  it('multi-org with a saved choice → binds the chosen org', async () => {
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_6',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_6',
      email: 'consultant@acme.com',
      role: 'user',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_a',
        role: 'admin',
        department: 'none',
        organizationId: 'org_a',
      },
      { id: 'mem_b', role: 'owner', department: 'it', organizationId: 'org_b' },
    ]);
    mockMcpBindingFindUnique.mockResolvedValue({ organizationId: 'org_b' });

    const { context, request } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_b');
    expect(request.memberId).toBe('mem_b');
    expect(request.userRoles).toEqual(['owner']);
  });

  it('multi-org with a stale choice (no longer a member) → asks them to pick', async () => {
    mockResolveMcpAccessToken.mockResolvedValue({
      userId: 'usr_7',
      scopes: 'openid',
    });
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_7',
      email: 'consultant@acme.com',
      role: 'user',
    });
    mockMemberFindMany.mockResolvedValue([
      {
        id: 'mem_a',
        role: 'admin',
        department: 'none',
        organizationId: 'org_a',
      },
      {
        id: 'mem_b',
        role: 'owner',
        department: 'none',
        organizationId: 'org_b',
      },
    ]);
    // Bound to an org they were removed from.
    mockMcpBindingFindUnique.mockResolvedValue({ organizationId: 'org_gone' });

    const { context } = createContext({
      authorization: 'Bearer mcp_access_token',
    });

    // 403 (token is valid — user just needs to pick an org), not a 401.
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

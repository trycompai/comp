import { UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Test } from '@nestjs/testing';
import { SKIP_ORG_CHECK_KEY } from './skip-org-check.decorator';

const mockGetSession = jest.fn();
const mockResolveMcpAccessToken = jest.fn();
const mockMemberFindFirst = jest.fn();
const mockMemberFindMany = jest.fn();
const mockUserFindUnique = jest.fn();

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
jest.mock('./api-key.service', () => ({ ApiKeyService: class {} }));
jest.mock('./app-access', () => ({
  hasAppAccess: jest.fn().mockResolvedValue(true),
}));
jest.mock('@db', () => ({
  db: {
    member: {
      findFirst: (...args: unknown[]) => mockMemberFindFirst(...args),
      findMany: (...args: unknown[]) => mockMemberFindMany(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
    },
    mcpOrgBinding: { findUnique: jest.fn().mockResolvedValue(null) },
  },
}));

import { HybridAuthGuard } from './hybrid-auth.guard';
import { ApiKeyService } from './api-key.service';

function createContext(headers: Record<string, string>) {
  const request: Record<string, unknown> = { headers };
  return { request, context: new ExecutionContextHost([request]) };
}

async function buildGuard({ skipOrgCheck }: { skipOrgCheck: boolean }) {
  const module = await Test.createTestingModule({
    providers: [
      HybridAuthGuard,
      { provide: ApiKeyService, useValue: {} },
      {
        provide: Reflector,
        useValue: {
          getAllAndOverride: jest.fn(
            (key: string) => key === SKIP_ORG_CHECK_KEY && skipOrgCheck,
          ),
        },
      },
    ],
  }).compile();
  return module.get(HybridAuthGuard);
}

const activeMember = {
  id: 'mem_1',
  role: 'admin',
  department: 'it',
  organizationId: 'org_1',
};

describe('HybridAuthGuard MCP OAuth tokens of banned users', () => {
  let guard: HybridAuthGuard;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockGetSession.mockResolvedValue(null);
    mockResolveMcpAccessToken.mockResolvedValue({ userId: 'usr_1' });
    mockMemberFindMany.mockResolvedValue([activeMember]);
    guard = await buildGuard({ skipOrgCheck: false });
  });

  const authorize = () =>
    guard.canActivate(
      createContext({ authorization: 'Bearer mcp-token' }).context,
    );

  it('refuses the token while the user is banned without expiry', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_1',
      email: 'user@example.com',
      role: 'user',
      banned: true,
      banExpires: null,
    });
    await expect(authorize()).rejects.toThrow(UnauthorizedException);
    expect(mockMemberFindMany).not.toHaveBeenCalled();
  });

  it('refuses the token while the ban has not yet expired', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_1',
      email: 'user@example.com',
      role: 'user',
      banned: true,
      banExpires: new Date(Date.now() + 60_000),
    });
    await expect(authorize()).rejects.toThrow(UnauthorizedException);
  });

  it('accepts the token when the ban has expired', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_1',
      email: 'user@example.com',
      role: 'user',
      banned: true,
      banExpires: new Date(Date.now() - 60_000),
    });
    await expect(authorize()).resolves.toBe(true);
  });

  it('accepts the token of a user who is not banned', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'usr_1',
      email: 'user@example.com',
      role: 'user',
      banned: false,
      banExpires: null,
    });
    await expect(authorize()).resolves.toBe(true);
  });
});

describe('HybridAuthGuard @SkipOrgCheck session organization', () => {
  let guard: HybridAuthGuard;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockGetSession.mockResolvedValue({
      user: { id: 'usr_1', email: 'user@example.com' },
      session: { id: 'session_1', activeOrganizationId: 'org_1' },
    });
    guard = await buildGuard({ skipOrgCheck: true });
  });

  it('sets the organization of an active member', async () => {
    mockMemberFindFirst.mockResolvedValue(activeMember);
    const { context, request } = createContext({ cookie: 'session=valid' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_1');
    expect(request.memberId).toBe('mem_1');
    expect(request.userRoles).toEqual(['admin']);
    expect(mockMemberFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'usr_1',
          organizationId: 'org_1',
          isActive: true,
          deactivated: false,
        },
      }),
    );
  });

  it('leaves the organization unset without an active Member row (missing, inactive or deactivated)', async () => {
    mockMemberFindFirst.mockResolvedValue(null);
    const { context, request } = createContext({ cookie: 'session=valid' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('');
    expect(request.memberId).toBeUndefined();
    expect(request.userRoles).toBeNull();
    expect(request.userId).toBe('usr_1');
  });

  it('still authenticates a session with no active organization', async () => {
    mockGetSession.mockResolvedValue({
      user: { id: 'usr_1', email: 'user@example.com' },
      session: { id: 'session_1', activeOrganizationId: null },
    });
    const { context, request } = createContext({ cookie: 'session=valid' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('');
    expect(mockMemberFindFirst).not.toHaveBeenCalled();
  });
});

import { UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Test } from '@nestjs/testing';
import { z } from 'zod';

const mockGetSession = jest.fn();
const mockMemberFindFirst = jest.fn();
const mockGetAllAndOverride = jest.fn();

jest.mock('./auth.server', () => ({
  auth: {
    api: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
    },
  },
}));
jest.mock('./mcp-access-token', () => ({
  readBearerToken: () => null,
  resolveMcpAccessToken: jest.fn().mockResolvedValue(null),
}));
jest.mock('./api-key.service', () => ({ ApiKeyService: class {} }));
jest.mock('./app-access', () => ({
  hasAppAccess: jest.fn().mockResolvedValue(true),
}));
jest.mock('./service-token.config', () => ({
  resolveServiceByToken: jest
    .fn()
    .mockReturnValue({ definition: { name: 'Trigger.dev' } }),
}));
jest.mock('@db', () => ({
  db: {
    member: {
      findFirst: (...args: unknown[]) => mockMemberFindFirst(...args),
    },
    organization: { findUnique: jest.fn().mockResolvedValue({ id: 'org_b' }) },
  },
}));

import { HybridAuthGuard } from './hybrid-auth.guard';
import { ApiKeyService } from './api-key.service';

interface Membership {
  id: string;
  organizationId: string;
  isActive: boolean;
}

const querySchema = z.object({
  where: z.object({
    userId: z.string(),
    organizationId: z.string(),
    isActive: z.boolean().optional(),
  }),
});

function createContext(headers: Record<string, string | string[]>) {
  const request: Record<string, unknown> = { headers };
  return { request, context: new ExecutionContextHost([request]) };
}

describe('HybridAuthGuard organization named by the page (X-Organization-Id)', () => {
  let guard: HybridAuthGuard;
  let members: Membership[];

  beforeEach(async () => {
    jest.clearAllMocks();
    members = [
      { id: 'mem_a', organizationId: 'org_a', isActive: true },
      { id: 'mem_b', organizationId: 'org_b', isActive: true },
    ];
    mockMemberFindFirst.mockImplementation((query: unknown) => {
      const { where } = querySchema.parse(query);
      const found = members.find(
        (m) =>
          where.userId === 'usr_1' &&
          m.organizationId === where.organizationId &&
          (where.isActive === undefined || m.isActive === where.isActive),
      );
      return Promise.resolve(
        found ? { id: found.id, role: 'admin', department: null } : null,
      );
    });
    // Another tab opened org B, so the session now points at B.
    mockGetSession.mockResolvedValue({
      user: { id: 'usr_1', email: 'user@example.com' },
      session: { id: 'session_1', activeOrganizationId: 'org_b' },
    });
    mockGetAllAndOverride.mockReturnValue(false);
    const module = await Test.createTestingModule({
      providers: [
        HybridAuthGuard,
        { provide: ApiKeyService, useValue: {} },
        {
          provide: Reflector,
          useValue: { getAllAndOverride: mockGetAllAndOverride },
        },
      ],
    }).compile();
    guard = module.get(HybridAuthGuard);
  });

  it('acts on the org the page names, not the session org another tab switched', async () => {
    const { context, request } = createContext({
      cookie: 'session=valid',
      'x-organization-id': 'org_a',
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_a');
    expect(request.memberId).toBe('mem_a');
  });

  it('refuses an org the user has no active membership in', async () => {
    members = members.map((m) =>
      m.organizationId === 'org_a' ? { ...m, isActive: false } : m,
    );
    const { context, request } = createContext({
      cookie: 'session=valid',
      'x-organization-id': 'org_a',
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(request.organizationId).toBeUndefined();
  });

  it('refuses an org the user is not a member of', async () => {
    const { context } = createContext({
      cookie: 'session=valid',
      'x-organization-id': 'org_other',
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('keeps the session org when no header is sent', async () => {
    const { context, request } = createContext({ cookie: 'session=valid' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_b');
    expect(request.memberId).toBe('mem_b');
  });

  it('ignores a repeated header and keeps the session org', async () => {
    const { context, request } = createContext({
      cookie: 'session=valid',
      'x-organization-id': ['org_a', 'org_other'],
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_b');
  });

  it('ignores the header on @SkipOrgCheck routes', async () => {
    mockGetAllAndOverride.mockImplementation((key: string) =>
      key === 'skipOrgCheck' ? true : false,
    );
    const { context, request } = createContext({
      cookie: 'session=valid',
      'x-organization-id': 'org_other',
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('org_b');
    // The session org is verified as an active membership; the header org is never used.
    expect(mockMemberFindFirst).toHaveBeenCalled();
    for (const [query] of mockMemberFindFirst.mock.calls) {
      expect(query.where.organizationId).toBe('org_b');
    }
  });
});

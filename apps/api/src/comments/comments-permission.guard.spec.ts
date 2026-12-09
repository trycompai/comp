import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

// Mock @db before importing the guard so the Prisma client doesn't try to
// initialize against a real DATABASE_URL in this unit-test env.
const findCommentMock = jest.fn();
jest.mock('@db', () => ({
  db: {
    comment: {
      findFirst: (...args: unknown[]) => findCommentMock(...args),
    },
  },
  CommentEntityType: {
    task: 'task',
    vendor: 'vendor',
    risk: 'risk',
    policy: 'policy',
    finding: 'finding',
  },
}));

// Mock the permission.guard module so we don't pull better-auth's init chain
// (the guard only borrows the PERMISSIONS_KEY constant + RequiredPermission
// type — both safe to redefine here).
jest.mock('../auth/permission.guard', () => ({
  PERMISSIONS_KEY: 'permissions',
}));

const resolveServiceByNameMock = jest.fn();
jest.mock('../auth/service-token.config', () => ({
  resolveServiceByName: (...args: unknown[]) =>
    resolveServiceByNameMock(...args),
}));

jest.mock('../auth/auth.server', () => ({
  auth: { api: { hasPermission: jest.fn() } },
}));

jest.mock('../auth/app-access', () => ({
  hasAppAccess: jest.fn().mockResolvedValue(true),
}));

import { CommentsPermissionGuard } from './comments-permission.guard';
import { auth } from '../auth/auth.server';

type MockRequest = {
  method: string;
  params?: Record<string, string>;
  organizationId?: string;
  apiKeyScopes?: string[];
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  headers: Record<string, string>;
  isApiKey?: boolean;
  isServiceToken?: boolean;
  isPlatformAdmin?: boolean;
};

function makeContext(request: MockRequest): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

const hasPermissionMock = auth.api.hasPermission as unknown as jest.Mock;

function reflectorWith(resource: string, action: string): Reflector {
  const reflector = new Reflector();
  jest
    .spyOn(reflector, 'getAllAndOverride')
    .mockReturnValue([{ resource, actions: [action] }]);
  return reflector;
}

describe('CommentsPermissionGuard', () => {
  beforeEach(() => {
    hasPermissionMock.mockReset();
    findCommentMock.mockReset();
  });

  it('resolves entityType from POST body and checks finding:update when finding', async () => {
    hasPermissionMock.mockResolvedValueOnce({ success: true });
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: { cookie: 'session=abc' },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(hasPermissionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          permissions: { finding: ['update'] },
        }),
      }),
    );
  });

  it('checks roles in the organization the request acts on', async () => {
    hasPermissionMock.mockResolvedValueOnce({ success: true });
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      organizationId: 'org_from_page_url',
      body: { entityType: 'task' },
      headers: { cookie: 'session=abc' },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(hasPermissionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ organizationId: 'org_from_page_url' }),
      }),
    );
  });

  it('resolves entityType from GET query and checks finding:read when finding', async () => {
    hasPermissionMock.mockResolvedValueOnce({ success: true });
    const guard = new CommentsPermissionGuard(reflectorWith('task', 'read'));
    const context = makeContext({
      method: 'GET',
      query: { entityType: 'finding' },
      headers: { cookie: 'session=abc' },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(hasPermissionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          permissions: { finding: ['read'] },
        }),
      }),
    );
  });

  describe.each(['PUT', 'DELETE'])('%s', (method) => {
    function commentContext(extra: Partial<MockRequest> = {}) {
      return makeContext({
        method,
        params: { commentId: 'cmt_1' },
        // A body entityType must not influence PUT/DELETE resolution.
        body: { entityType: 'task' },
        headers: { cookie: 'session=abc' },
        organizationId: 'org_123',
        ...extra,
      });
    }

    it('checks the stored comment entityType, looked up within the org', async () => {
      findCommentMock.mockResolvedValueOnce({ entityType: 'finding' });
      hasPermissionMock.mockResolvedValueOnce({ success: true });
      const guard = new CommentsPermissionGuard(reflectorWith('task', 'update'));

      await expect(guard.canActivate(commentContext())).resolves.toBe(true);
      expect(findCommentMock).toHaveBeenCalledWith({
        where: { id: 'cmt_1', organizationId: 'org_123' },
        select: { entityType: true },
      });
      expect(hasPermissionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            permissions: { finding: ['update'] },
          }),
        }),
      );
    });

    it.each(['finding', 'policy', 'vendor', 'risk'])(
      'rejects a task:update API key on a comment attached to a %s',
      async (entityType) => {
        findCommentMock.mockResolvedValueOnce({ entityType });
        const guard = new CommentsPermissionGuard(
          reflectorWith('task', 'update'),
        );
        const context = commentContext({
          headers: {},
          isApiKey: true,
          apiKeyScopes: ['task:update', 'task:read'],
        });

        await expect(guard.canActivate(context)).rejects.toThrow(
          ForbiddenException,
        );
      },
    );

    it('falls back to the metadata resource when the comment is not in the org', async () => {
      findCommentMock.mockResolvedValueOnce(null);
      hasPermissionMock.mockResolvedValueOnce({ success: true });
      const guard = new CommentsPermissionGuard(reflectorWith('task', 'update'));

      await expect(guard.canActivate(commentContext())).resolves.toBe(true);
      expect(hasPermissionMock).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            permissions: { task: ['update'] },
          }),
        }),
      );
    });
  });

  it('falls back to the metadata resource for unknown entityType values', async () => {
    hasPermissionMock.mockResolvedValueOnce({ success: true });
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'not-an-entity' },
      headers: { cookie: 'session=abc' },
    });
    await guard.canActivate(context);
    expect(hasPermissionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          permissions: { task: ['update'] },
        }),
      }),
    );
  });

  it('throws ForbiddenException when better-auth rejects', async () => {
    hasPermissionMock.mockResolvedValueOnce({ success: false });
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: { cookie: 'session=abc' },
    });
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('allows API keys whose scopes include the resolved permission', async () => {
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: {},
      isApiKey: true,
    });
    // Inject explicit scope set on the request — entityType=finding requires
    // `finding:update`, NOT `task:update`.
    (context.switchToHttp().getRequest() as { apiKeyScopes: string[] }).apiKeyScopes =
      ['finding:update'];
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(hasPermissionMock).not.toHaveBeenCalled();
  });

  it('rejects API keys whose scopes do not include the resolved permission (no bypass)', async () => {
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: {},
      isApiKey: true,
    });
    (context.switchToHttp().getRequest() as { apiKeyScopes: string[] }).apiKeyScopes =
      ['task:update']; // wrong scope
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects service tokens whose allowlist lacks the resolved permission', async () => {
    resolveServiceByNameMock.mockReturnValueOnce({
      permissions: ['task:update'],
    });
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: {},
      isServiceToken: true,
    });
    (context.switchToHttp().getRequest() as { serviceName: string }).serviceName =
      'svc-test';
    await expect(guard.canActivate(context)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('allows service tokens whose allowlist includes the resolved permission', async () => {
    resolveServiceByNameMock.mockReturnValueOnce({
      permissions: ['finding:update'],
    });
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: {},
      isServiceToken: true,
    });
    (context.switchToHttp().getRequest() as { serviceName: string }).serviceName =
      'svc-test';
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('returns true without invoking better-auth for platform admins', async () => {
    const guard = new CommentsPermissionGuard(
      reflectorWith('task', 'update'),
    );
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: {},
      isPlatformAdmin: true,
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(hasPermissionMock).not.toHaveBeenCalled();
  });

  it('returns true when no @RequirePermission metadata is set (endpoint opted out)', async () => {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    const guard = new CommentsPermissionGuard(reflector);
    const context = makeContext({
      method: 'POST',
      body: { entityType: 'finding' },
      headers: {},
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});

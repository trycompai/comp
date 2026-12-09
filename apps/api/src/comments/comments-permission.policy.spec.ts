import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

const findMemberMock = jest.fn();
jest.mock('@db', () => ({
  db: {
    comment: { findFirst: jest.fn() },
    member: { findFirst: (...args: unknown[]) => findMemberMock(...args) },
  },
  CommentEntityType: {
    task: 'task',
    vendor: 'vendor',
    risk: 'risk',
    policy: 'policy',
    finding: 'finding',
  },
}));
jest.mock('../auth/permission.guard', () => ({
  PERMISSIONS_KEY: 'permissions',
}));
jest.mock('../auth/service-token.config', () => ({
  resolveServiceByName: jest.fn(),
}));
jest.mock('../auth/auth.server', () => ({
  auth: { api: { hasPermission: jest.fn() } },
}));
const hasAppAccessMock = jest.fn();
jest.mock('../auth/app-access', () => ({
  hasAppAccess: (...args: unknown[]) => hasAppAccessMock(...args),
}));

import { CommentsPermissionGuard } from './comments-permission.guard';
import { auth } from '../auth/auth.server';

const hasPermissionMock = auth.api.hasPermission as unknown as jest.Mock;

function guardFor(): CommentsPermissionGuard {
  const reflector = new Reflector();
  jest
    .spyOn(reflector, 'getAllAndOverride')
    .mockReturnValue([{ resource: 'task', actions: ['read'] }]);
  return new CommentsPermissionGuard(reflector);
}

function contextFor(entityType: string): ExecutionContext {
  const request = {
    method: 'GET',
    query: { entityType },
    userId: 'usr_1',
    organizationId: 'org_1',
    headers: { cookie: 'session=abc' },
  };
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('CommentsPermissionGuard policy threads', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    hasPermissionMock.mockResolvedValue({ success: true });
  });

  it('denies a portal-only member (policy:read, no app access)', async () => {
    findMemberMock.mockResolvedValue({ role: 'employee' });
    hasAppAccessMock.mockResolvedValue(false);
    await expect(guardFor().canActivate(contextFor('policy'))).rejects.toThrow(
      ForbiddenException,
    );
    expect(hasAppAccessMock).toHaveBeenCalledWith('org_1', 'employee');
  });

  it('denies when the member is not found', async () => {
    findMemberMock.mockResolvedValue(null);
    await expect(guardFor().canActivate(contextFor('policy'))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('allows a member with app access (owner, admin, auditor)', async () => {
    findMemberMock.mockResolvedValue({ role: 'auditor' });
    hasAppAccessMock.mockResolvedValue(true);
    await expect(guardFor().canActivate(contextFor('policy'))).resolves.toBe(
      true,
    );
  });

  it('does not require app access for other entity types', async () => {
    await expect(guardFor().canActivate(contextFor('task'))).resolves.toBe(
      true,
    );
    expect(findMemberMock).not.toHaveBeenCalled();
  });
});

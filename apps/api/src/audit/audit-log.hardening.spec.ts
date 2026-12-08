import { Body, CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IsArray, IsOptional, IsString } from 'class-validator';
import { of } from 'rxjs';

jest.mock('../auth/auth.server', () => ({
  auth: { api: { hasPermission: jest.fn() } },
}));

const mockCreate = jest.fn();
const mockPolicyFindUnique = jest.fn();
const mockMemberFindMany = jest.fn();
const mockControlFindMany = jest.fn();
jest.mock('@db', () => ({
  db: {
    auditLog: { create: (...args: unknown[]) => mockCreate(...args) },
    policy: {
      findUnique: (...args: unknown[]) => mockPolicyFindUnique(...args),
    },
    control: {
      findMany: (...args: unknown[]) => mockControlFindMany(...args),
    },
    member: {
      findMany: (...args: unknown[]) => mockMemberFindMany(...args),
    },
  },
  AuditLogEntityType: {
    organization: 'organization',
    policy: 'policy',
    task: 'task',
    people: 'people',
    risk: 'risk',
    vendor: 'vendor',
    control: 'control',
    finding: 'finding',
  },
  CommentEntityType: { task: 'task', policy: 'policy' },
  Prisma: {},
}));

jest.mock('@trycompai/auth', () => ({
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
  RESTRICTED_ROLES: [],
  PRIVILEGED_ROLES: [],
}));

import { AuditLogInterceptor } from './audit-log.interceptor';
import { ActingUserResolver } from '../auth/acting-user.service';
import { PERMISSIONS_KEY } from '../auth/permission.guard';
import { getAcceptedBodyKeys } from './audit-log.body-keys';
import { AuditBodyKeys } from './skip-audit-log.decorator';

class ApproverDto {
  @IsOptional()
  @IsString()
  approverId?: string;
}

class FrequencyDto {
  @IsOptional()
  @IsString()
  frequency?: string;
}

class TestController {
  approve(@Body() body: ApproverDto) {
    return body;
  }

  update(@Body() body: FrequencyDto) {
    return body;
  }

  inline(@Body() body: { assigneeId?: string }) {
    return body;
  }

  @AuditBodyKeys('approverId', 'comment')
  declaredInline(@Body() body: { approverId: string; comment?: string }) {
    return body;
  }
}

class ControlIdsDto {
  @IsArray()
  controlIds!: string[];
}

class MappingController {
  map(@Body() body: ControlIdsDto) {
    return body;
  }
}

type RequestOverrides = {
  method: string;
  url: string;
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  controllerClass?: Function;
  handlerName?: string;
};

function makeContext(overrides: RequestOverrides): ExecutionContext {
  const controllerClass = overrides.controllerClass;
  const handlerName = overrides.handlerName;
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        method: overrides.method,
        url: overrides.url,
        organizationId: 'org_mine',
        userId: 'user_1',
        memberId: 'mem_1',
        params: overrides.params ?? {},
        body: overrides.body,
        headers: {},
      }),
    }),
    getHandler: () =>
      controllerClass && handlerName
        ? controllerClass.prototype[handlerName]
        : jest.fn(),
    getClass: () => controllerClass ?? jest.fn(),
  } as unknown as ExecutionContext;
}

const handler = (response: unknown = { id: 'new_1' }): CallHandler => ({
  handle: () => of(response),
});

async function runAudit({
  resource,
  action,
  request,
  response,
}: {
  resource: string;
  action: string;
  request: RequestOverrides;
  response?: unknown;
}): Promise<{ description: string; entityType: unknown; data: Record<string, unknown> } | null> {
  const reflector = new Reflector();
  jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) =>
    key === PERMISSIONS_KEY ? [{ resource, actions: [action] }] : undefined,
  );
  const interceptor = new AuditLogInterceptor(
    reflector,
    { resolve: jest.fn() } as unknown as ActingUserResolver,
  );
  await new Promise<void>((resolve) => {
    interceptor
      .intercept(makeContext(request), handler(response))
      .subscribe({ complete: () => resolve() });
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const call = mockCreate.mock.calls[0]?.[0];
  return call ? call.data : null;
}

beforeEach(() => {
  mockCreate.mockReset().mockResolvedValue({});
  mockPolicyFindUnique.mockReset().mockResolvedValue(null);
  mockMemberFindMany.mockReset().mockResolvedValue([]);
  mockControlFindMany.mockReset().mockResolvedValue([]);
});

describe('audit labels ignore the query string', () => {
  it('logs DELETE /v1/policies/:id?x=/comments as a policy deletion', async () => {
    const row = await runAudit({
      resource: 'policy',
      action: 'delete',
      request: {
        method: 'DELETE',
        url: '/v1/policies/pol_1?x=/comments',
        params: { id: 'pol_1' },
      },
    });
    expect(row?.description).toBe('Deleted policy');
    expect(row?.entityType).toBe('policy');
  });

  it('keeps the diff of PATCH /v1/policies/:id?x=/policies/a/versions/b', async () => {
    mockPolicyFindUnique.mockResolvedValue({ frequency: 'yearly' });
    const row = await runAudit({
      resource: 'policy',
      action: 'update',
      request: {
        method: 'PATCH',
        url: '/v1/policies/pol_1?x=/policies/a/versions/b',
        params: { id: 'pol_1' },
        body: { frequency: 'monthly' },
      },
    });
    expect(row?.description).toBe('Updated policy');
    expect(row?.data.changes).toEqual({
      frequency: { previous: 'yearly', current: 'monthly' },
    });
  });

  it('does not log POST /v1/policies/:id/versions?x=/accept-changes as an approval', async () => {
    const row = await runAudit({
      resource: 'policy',
      action: 'update',
      request: {
        method: 'POST',
        url: '/v1/policies/pol_1/versions?x=/accept-changes',
        params: { id: 'pol_1' },
      },
      response: { data: { version: 2 } },
    });
    expect(row?.description).toBe('Created policy version 2');
  });

  it('does not log POST /v1/task-management?x=/comments as a comment', async () => {
    const row = await runAudit({
      resource: 'task',
      action: 'create',
      request: {
        method: 'POST',
        url: '/v1/task-management?x=/comments',
        body: { entityType: 'policy', entityId: 'pol_other' },
      },
    });
    expect(row?.description).toBe('Created task');
    expect(row?.entityType).toBe('task');
  });

  it('does not relabel POST /v1/people?x=/regenerate', async () => {
    const row = await runAudit({
      resource: 'member',
      action: 'create',
      request: { method: 'POST', url: '/v1/people?x=/regenerate' },
    });
    expect(row?.description).toBe('Created member');
  });

  it('produces no relation mapping from a path-shaped query string', async () => {
    const row = await runAudit({
      resource: 'risk',
      action: 'create',
      request: {
        method: 'POST',
        url: '/v1/risks?x=/v1/policies/pol_x/controls',
        params: { id: 'pol_x' },
        body: { controlIds: ['ctl_foreign'] },
      },
    });
    expect(row?.description).toBe('Created risk');
    expect(mockPolicyFindUnique).not.toHaveBeenCalled();
    expect(mockControlFindMany).not.toHaveBeenCalled();
  });
});

describe('audit lookups are scoped to the caller organization', () => {
  it('leaves no foreign control or policy names in a mapping row', async () => {
    const row = await runAudit({
      resource: 'policy',
      action: 'update',
      request: {
        method: 'POST',
        url: '/v1/policies/pol_foreign/controls',
        params: { id: 'pol_foreign' },
        body: { controlIds: ['ctl_foreign'] },
        controllerClass: MappingController,
        handlerName: 'map',
      },
    });
    expect(mockPolicyFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pol_foreign', organizationId: 'org_mine' },
      }),
    );
    expect(mockControlFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['ctl_foreign'] }, organizationId: 'org_mine' },
      }),
    );
    expect(row?.data.changes).toEqual({
      controls: { previous: 'None', current: 'ctl_foreign' },
    });
  });

  it('resolves a foreign approverId to nothing', async () => {
    const row = await runAudit({
      resource: 'policy',
      action: 'update',
      request: {
        method: 'PATCH',
        url: '/v1/policies/pol_1',
        params: { id: 'pol_1' },
        body: { approverId: 'mem_foreign' },
        controllerClass: TestController,
        handlerName: 'approve',
      },
    });
    expect(mockMemberFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['mem_foreign'] }, organizationId: 'org_mine' },
      }),
    );
    expect(row?.data.changes).toEqual({
      approver: { previous: 'Unassigned', current: 'Unassigned' },
    });
  });
});

describe('member references outside the route input', () => {
  it('records no assignee when the route DTO lacks assigneeId', async () => {
    const row = await runAudit({
      resource: 'policy',
      action: 'update',
      request: {
        method: 'PATCH',
        url: '/v1/policies/pol_1',
        params: { id: 'pol_1' },
        body: { frequency: 'monthly', assigneeId: 'mem_x' },
        controllerClass: TestController,
        handlerName: 'update',
      },
    });
    expect(mockMemberFindMany).not.toHaveBeenCalled();
    expect(row?.data.changes).not.toHaveProperty('assignee');
    expect(row?.data.changes).not.toHaveProperty('assigneeId');
  });

  it('records no assignee when the route has no DTO class', async () => {
    const row = await runAudit({
      resource: 'policy',
      action: 'update',
      request: {
        method: 'PATCH',
        url: '/v1/policies/pol_1',
        params: { id: 'pol_1' },
        body: { assigneeId: 'mem_x', frequency: 'monthly' },
        controllerClass: TestController,
        handlerName: 'inline',
      },
    });
    expect(mockMemberFindMany).not.toHaveBeenCalled();
    expect(row?.data.changes).toEqual({
      frequency: { previous: null, current: 'monthly' },
    });
  });
});

describe('getAcceptedBodyKeys', () => {
  it('lists DTO properties and returns null without a DTO', () => {
    expect(
      getAcceptedBodyKeys({ controllerClass: TestController, handlerName: 'approve' }),
    ).toEqual(new Set(['approverId']));
    expect(
      getAcceptedBodyKeys({ controllerClass: TestController, handlerName: 'inline' }),
    ).toBeNull();
    expect(
      getAcceptedBodyKeys({ controllerClass: undefined, handlerName: undefined }),
    ).toBeNull();
  });

  it('uses @AuditBodyKeys on an inline-typed route', () => {
    expect(
      getAcceptedBodyKeys({
        controllerClass: TestController,
        handlerName: 'declaredInline',
      }),
    ).toEqual(new Set(['approverId', 'comment']));
  });
});

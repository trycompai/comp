jest.mock('@db', () => ({
  db: {},
  Prisma: { PrismaClientKnownRequestError: class extends Error {} },
  TaskFrequency: { daily: 'daily' },
}));

const ROLE_PERMISSIONS: Record<string, Record<string, string[]>> = {
  admin: {
    integration: ['create', 'read', 'update', 'delete'],
    task: ['create', 'read', 'update', 'delete'],
  },
  auditor: { integration: ['read'], task: ['read'] },
  'automation-editor': { integration: ['read'], task: ['read', 'update'] },
};

function grants(
  perms: Record<string, string[]>,
  required: Record<string, string[]>,
): boolean {
  return Object.entries(required).every(([resource, actions]) =>
    actions.every((action) => perms[resource]?.includes(action) ?? false),
  );
}

// The session path asks better-auth; the mock answers for the role named in
// the cookie header.
jest.mock('../auth/auth.server', () => ({
  auth: {
    api: {
      hasPermission: ({
        headers,
        body,
      }: {
        headers: Headers;
        body: { permissions: Record<string, string[]> };
      }) =>
        Promise.resolve({
          success: grants(
            ROLE_PERMISSIONS[headers.get('cookie') ?? ''] ?? {},
            body.permissions,
          ),
        }),
    },
  },
}));

jest.mock('../auth/app-access', () => ({
  resolveRolePermissions: (_org: string, roles: string[]) =>
    Promise.resolve(
      roles.reduce<Record<string, string[]>>((merged, role) => {
        for (const [resource, actions] of Object.entries(
          ROLE_PERMISSIONS[role] ?? {},
        )) {
          merged[resource] = [...(merged[resource] ?? []), ...actions];
        }
        return merged;
      }, {}),
    ),
  permissionsGrant: (
    perms: Record<string, string[]>,
    resource: string,
    action: string,
  ) => perms[resource]?.includes(action) ?? false,
}));

jest.mock('@trycompai/auth', () => ({
  RESTRICTED_ROLES: ['employee', 'contractor'],
  PRIVILEGED_ROLES: ['owner', 'admin', 'auditor'],
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionGuard } from '../auth/permission.guard';
import { BrowserAuthProfilesController } from './browser-auth-profiles.controller';
import { BrowserbaseController } from './browserbase.controller';

type Caller =
  | { kind: 'session'; role: string }
  | { kind: 'mcp'; role: string }
  | { kind: 'apiKey'; scopes: string[] };

/** Every route that starts, steers or closes a cloud browser session. */
const SESSION_ROUTES = [
  ['POST session', BrowserbaseController, 'createSession'],
  ['POST session/close', BrowserbaseController, 'closeSession'],
  ['POST check-auth', BrowserbaseController, 'checkAuth'],
  ['POST navigate', BrowserbaseController, 'navigateToUrl'],
  [
    'POST profiles/:profileId/session',
    BrowserAuthProfilesController,
    'startProfileSession',
  ],
] as const;

type Controller = (typeof SESSION_ROUTES)[number][1];

function requestFor(caller: Caller): Record<string, unknown> {
  const base = {
    organizationId: 'org_1',
    method: 'POST',
    url: '/v1/browserbase/session',
  };
  if (caller.kind === 'apiKey') {
    return {
      ...base,
      headers: {},
      isApiKey: true,
      apiKeyScopes: caller.scopes,
    };
  }
  if (caller.kind === 'mcp') {
    return {
      ...base,
      headers: {},
      isMcpOAuth: true,
      userRoles: [caller.role],
    };
  }
  return {
    ...base,
    headers: { cookie: caller.role },
    userRoles: [caller.role],
  };
}

function check({
  controller,
  method,
  caller,
}: {
  controller: Controller;
  method: string;
  caller: Caller;
}): Promise<boolean> {
  const handler: unknown = Object.getOwnPropertyDescriptor(
    controller.prototype,
    method,
  )?.value;
  if (typeof handler !== 'function') throw new Error(`${method} not found`);
  const context = {
    getHandler: () => handler,
    getClass: () => controller,
    switchToHttp: () => ({ getRequest: () => requestFor(caller) }),
  } as unknown as ExecutionContext;
  return new PermissionGuard(new Reflector()).canActivate(context);
}

const READ_ONLY_CALLERS: Caller[] = [
  { kind: 'session', role: 'auditor' },
  { kind: 'mcp', role: 'auditor' },
  { kind: 'apiKey', scopes: ['integration:read', 'task:read'] },
];

const WRITE_CALLERS: Caller[] = [
  { kind: 'session', role: 'admin' },
  { kind: 'mcp', role: 'admin' },
  { kind: 'apiKey', scopes: ['integration:update'] },
];

const TASK_UPDATE_CALLERS: Caller[] = [
  { kind: 'session', role: 'automation-editor' },
  { kind: 'mcp', role: 'automation-editor' },
  { kind: 'apiKey', scopes: ['task:update'] },
];

describe('Browserbase session routes need integration:update', () => {
  describe.each(SESSION_ROUTES)('%s', (_route, controller, method) => {
    it.each(READ_ONLY_CALLERS)(
      'denies a caller with integration:read only (%o)',
      async (caller) => {
        await expect(
          check({ controller, method, caller }),
        ).rejects.toBeInstanceOf(ForbiddenException);
      },
    );

    it.each(WRITE_CALLERS)(
      'allows a caller with integration:update (%o)',
      async (caller) => {
        await expect(check({ controller, method, caller })).resolves.toBe(true);
      },
    );
  });

  // Automation runs and instruction tests (task:update) close the sessions
  // that they open from the task page.
  it.each(TASK_UPDATE_CALLERS)(
    'lets a task:update caller close a session (%o)',
    async (caller) => {
      await expect(
        check({
          controller: BrowserbaseController,
          method: 'closeSession',
          caller,
        }),
      ).resolves.toBe(true);
    },
  );

  const nonCloseRoutes = SESSION_ROUTES.filter(
    ([, , method]) => method !== 'closeSession',
  );
  describe.each(nonCloseRoutes)('%s', (_route, controller, method) => {
    it.each(TASK_UPDATE_CALLERS)(
      'denies a task:update caller without integration:update (%o)',
      async (caller) => {
        await expect(
          check({ controller, method, caller }),
        ).rejects.toBeInstanceOf(ForbiddenException);
      },
    );
  });
});

/**
 * Publishing a version and enabling an automation both put a script on the
 * schedule, where it runs unattended and can call `getSecret` over every secret
 * in the organization. Both therefore need secret:read beside task:update.
 *
 * Mocks are declared before the SUT import so the guards' transitive
 * dependencies (Prisma, better-auth) never instantiate.
 */

jest.mock('@db', () => ({
  ...jest.requireActual('@prisma/client'),
  db: {},
  Prisma: {},
}));

jest.mock('../../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn(), hasPermission: jest.fn() } },
}));

jest.mock('@trycompai/auth', () => ({
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
  RESTRICTED_ROLES: [],
  PRIVILEGED_ROLES: [],
}));

jest.mock('./can-read-secrets', () => ({ canReadSecrets: jest.fn() }));

import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HybridAuthGuard } from '../../auth/hybrid-auth.guard';
import { PERMISSIONS_KEY, PermissionGuard } from '../../auth/permission.guard';
import type { AuthContext } from '../../auth/types';
import { TasksService } from '../tasks.service';
import { AutomationsController } from './automations.controller';
import { AutomationsService } from './automations.service';
import { canReadSecrets } from './can-read-secrets';

describe('AutomationsController — publishing a version', () => {
  it('requires task:update and secret:read', () => {
    expect(
      new Reflector().get(
        PERMISSIONS_KEY,
        AutomationsController.prototype.createVersion,
      ),
    ).toEqual([
      { resource: 'task', actions: ['update'] },
      { resource: 'secret', actions: ['read'] },
    ]);
  });
});

const AUTH_CONTEXT: AuthContext = {
  organizationId: 'org_1',
  authType: 'session',
  isApiKey: false,
  isPlatformAdmin: false,
  userRoles: ['custom-task-editor'],
};

describe('AutomationsController — enabling an automation', () => {
  let controller: AutomationsController;
  let automations: { update: jest.Mock };
  let tasks: { verifyTaskAccess: jest.Mock };
  const canReadSecretsMock = canReadSecrets as jest.MockedFunction<
    typeof canReadSecrets
  >;

  beforeEach(async () => {
    automations = { update: jest.fn().mockResolvedValue({ id: 'ea_1' }) };
    tasks = { verifyTaskAccess: jest.fn().mockResolvedValue(undefined) };
    canReadSecretsMock.mockReset();

    const moduleRef = await Test.createTestingModule({
      controllers: [AutomationsController],
      providers: [
        { provide: AutomationsService, useValue: automations },
        { provide: TasksService, useValue: tasks },
      ],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(AutomationsController);
  });

  it('refuses to enable for a task:update-only caller without secret:read', async () => {
    canReadSecretsMock.mockResolvedValue(false);

    await expect(
      controller.updateAutomation(
        'org_1',
        'tsk_1',
        'ea_1',
        { isEnabled: true },
        AUTH_CONTEXT,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(canReadSecretsMock).toHaveBeenCalledWith(AUTH_CONTEXT);
    expect(automations.update).not.toHaveBeenCalled();
  });

  it('enables for an admin who may read secrets', async () => {
    canReadSecretsMock.mockResolvedValue(true);

    const result = await controller.updateAutomation(
      'org_1',
      'tsk_1',
      'ea_1',
      { isEnabled: true },
      { ...AUTH_CONTEXT, userRoles: ['admin'] },
    );

    expect(automations.update).toHaveBeenCalledWith({
      organizationId: 'org_1',
      taskId: 'tsk_1',
      automationId: 'ea_1',
      updateAutomationDto: { isEnabled: true },
    });
    expect(result).toEqual({ id: 'ea_1' });
  });

  it('still lets a caller without secret:read turn an automation off', async () => {
    canReadSecretsMock.mockResolvedValue(false);

    await controller.updateAutomation(
      'org_1',
      'tsk_1',
      'ea_1',
      { isEnabled: false },
      AUTH_CONTEXT,
    );

    expect(canReadSecretsMock).not.toHaveBeenCalled();
    expect(automations.update).toHaveBeenCalled();
  });

  it('leaves metadata edits on task:update alone', async () => {
    await controller.updateAutomation(
      'org_1',
      'tsk_1',
      'ea_1',
      { description: 'Pulls the roster' },
      AUTH_CONTEXT,
    );

    expect(canReadSecretsMock).not.toHaveBeenCalled();
    expect(automations.update).toHaveBeenCalled();
  });
});

describe('AutomationsController — run evidence', () => {
  const run = {
    id: 'ear_1',
    status: 'completed',
    startedAt: new Date('2026-01-01'),
    completedAt: new Date('2026-01-01'),
    success: false,
    error: 'Script failed',
    logs: [{ line: 'secret roster' }],
    output: { users: ['a@example.com'] },
    evaluationStatus: 'pass',
    evaluationReason: 'All users have MFA',
    evidenceAutomation: { name: 'Roster' },
  };
  const hidden = {
    logs: null,
    output: null,
    evaluationStatus: null,
    evaluationReason: null,
  };
  const metadata = {
    id: 'ear_1',
    status: 'completed',
    error: 'Script failed',
    evidenceAutomation: { name: 'Roster' },
  };
  const apiKeyCaller = (scopes: string[]): AuthContext => ({
    organizationId: 'org_1',
    authType: 'api-key',
    isApiKey: true,
    isPlatformAdmin: false,
    apiKeyScopes: scopes,
    userRoles: null,
  });
  const tasks = {
    verifyTaskAccess: jest.fn().mockResolvedValue(undefined),
    getTaskAutomationRuns: jest.fn().mockResolvedValue([run]),
  };
  const automations = {
    findRunsByAutomationId: jest.fn().mockResolvedValue([run]),
  };
  const controller = new AutomationsController(
    automations as unknown as AutomationsService,
    tasks as unknown as TasksService,
  );

  it('gives task:read-only callers run metadata without logs, output or evaluation', async () => {
    const caller = apiKeyCaller(['task:read']);

    const byAutomation = await controller.getAutomationRuns(
      'org_1',
      'tsk_1',
      'ea_1',
      caller,
    );
    const byTask = await controller.getTaskAutomationRuns(
      'org_1',
      'tsk_1',
      caller,
    );

    expect(byAutomation[0]).toMatchObject({ ...metadata, ...hidden });
    expect(byTask[0]).toMatchObject({ ...metadata, ...hidden });
  });

  it('gives evidence:read callers the full runs', async () => {
    const caller = apiKeyCaller(['task:read', 'evidence:read']);

    expect(
      await controller.getAutomationRuns('org_1', 'tsk_1', 'ea_1', caller),
    ).toEqual([run]);
    expect(
      await controller.getTaskAutomationRuns('org_1', 'tsk_1', caller),
    ).toEqual([run]);
  });
});

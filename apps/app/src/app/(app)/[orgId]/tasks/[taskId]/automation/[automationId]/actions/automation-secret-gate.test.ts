import { beforeEach, describe, expect, it, vi } from 'vitest';

// Running, publishing or enabling an automation hands its script `getSecret`
// over every secret in the organization, so each needs secret:read beside
// task:update.
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  permission: vi.fn(),
  member: vi.fn(),
  automation: vi.fn(),
  fetch: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
}));
vi.mock('@/utils/auth', () => ({
  auth: { api: { getSession: mocks.session, hasPermission: mocks.permission } },
}));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: mocks.member },
    evidenceAutomation: { findUnique: mocks.automation },
  },
}));
vi.mock('@/lib/api-server', () => ({ serverApi: { post: mocks.post, patch: mocks.patch } }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import {
  executeAutomationScript,
  publishAutomation,
  toggleAutomationEnabled,
} from './task-automation-actions';

type PermissionCall = { body: { permission: Record<string, string[]> } };
const grant = (granted: Record<string, string[]>) =>
  mocks.permission.mockImplementation(async ({ body }: PermissionCall) => ({
    success: Object.entries(body.permission).every(([resource, actions]) =>
      actions.every((action) => (granted[resource] ?? []).includes(action)),
    ),
  }));
const ADMIN = { task: ['read', 'update'], secret: ['read'] };
const TASK_EDITOR = { task: ['read', 'update'] };

const gated = [
  ['execute', () => executeAutomationScript({ orgId: 'org_1', taskId: 'tsk_1', automationId: 'aut_1' })],
  ['publish', () => publishAutomation('org_1', 'tsk_1', 'aut_1')],
  ['enable', () => toggleAutomationEnabled('tsk_1', 'aut_1', true)],
] as const;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubEnv('ENTERPRISE_API_SECRET', 'test-secret');
  vi.stubEnv('NEXT_PUBLIC_ENTERPRISE_API_URL', 'https://enterprise.example');
  mocks.session.mockResolvedValue({
    session: { activeOrganizationId: 'org_1' },
    user: { id: 'user_1' },
  });
  mocks.member.mockResolvedValue({ id: 'mem_1' });
  mocks.automation.mockResolvedValue({ taskId: 'tsk_1', task: { organizationId: 'org_1' } });
  mocks.post.mockResolvedValue({ status: 201, data: { success: true, version: { version: 1 } } });
  mocks.patch.mockResolvedValue({ status: 200, data: {} });
  mocks.fetch.mockImplementation(
    async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { runId: 'run_1', success: true, version: 1, scriptKey: 'org_1/tsk_1/aut_1.v1.js' },
        }),
        { status: 200 },
      ),
  );
});

describe('secret:read gate on running, publishing and enabling', () => {
  it.each(gated)('denies a task:update-only member: %s', async (_name, action) => {
    grant(TASK_EDITOR);
    expect(await action()).toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it.each(gated)('allows an admin: %s', async (_name, action) => {
    grant(ADMIN);
    expect((await action()).success).toBe(true);
  });

  it('still lets a task:update-only member turn an automation off', async () => {
    grant(TASK_EDITOR);
    expect(await toggleAutomationEnabled('tsk_1', 'aut_1', false)).toEqual({ success: true });
    expect(mocks.patch).toHaveBeenCalledWith('/v1/tasks/tsk_1/automations/aut_1', {
      isEnabled: false,
    });
  });
});

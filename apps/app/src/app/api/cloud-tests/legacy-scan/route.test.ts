import {
  INACTIVE,
  OFFBOARDED,
  findFirstOverMembership,
  storedMembership,
} from '@/test-utils/mocks/stored-membership';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSession, memberFindFirst, trigger, retrieve } = vi.hoisted(() => ({
  getSession: vi.fn(),
  memberFindFirst: vi.fn(),
  trigger: vi.fn(),
  retrieve: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('@/utils/auth', () => ({ auth: { api: { getSession } } }));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: memberFindFirst },
    organizationRole: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('@trigger.dev/sdk', () => ({ tasks: { trigger }, runs: { retrieve } }));
vi.mock('@/trigger/tasks/integration/run-integration-tests', () => ({
  runIntegrationTests: {},
}));

import { POST } from './route';

const ORG = 'org_1';

function request() {
  return new NextRequest('http://test/api/cloud-tests/legacy-scan', {
    method: 'POST',
    body: JSON.stringify({ integrationId: 'int_1' }),
  });
}

function storeMembership(flags: { role?: string; deactivated?: boolean; isActive?: boolean }) {
  memberFindFirst.mockImplementation(
    findFirstOverMembership(storedMembership({ organizationId: ORG, ...flags })),
  );
}

// The scan task reads the org's integrations with no user attached, so this
// route is the only place the caller is checked.
describe('POST /api/cloud-tests/legacy-scan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({
      user: { id: 'usr_1' },
      session: { activeOrganizationId: ORG },
    });
    trigger.mockResolvedValue({ id: 'run_1' });
    retrieve.mockResolvedValue({ id: 'run_1', isCompleted: true, isSuccess: true, output: {} });
  });

  it('runs the scan for an active member with integration:update', async () => {
    storeMembership({ role: 'admin', deactivated: false, isActive: true });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(trigger).toHaveBeenCalledWith(
      'run-integration-tests',
      { organizationId: ORG, integrationId: 'int_1' },
      { tags: [ORG] },
    );
  });

  it.each([
    ['an Inactive', INACTIVE],
    ['an offboarded', OFFBOARDED],
  ])('refuses %s member with 403 and runs nothing', async (_label, flags) => {
    storeMembership({ role: 'admin', ...flags });

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('refuses an employee without integration:update', async () => {
    storeMembership({ role: 'employee', deactivated: false, isActive: true });

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('refuses a caller without a session with 401', async () => {
    getSession.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(trigger).not.toHaveBeenCalled();
  });
});

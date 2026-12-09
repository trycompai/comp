import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  policyFindMany: vi.fn(),
  resolveUserPermissions: vi.fn(),
}));

vi.mock('@db/server', () => ({
  db: { policy: { findMany: mocks.policyFindMany } },
}));
vi.mock('@/lib/permissions.server', () => ({
  resolveUserPermissions: mocks.resolveUserPermissions,
}));

import { getEmployeePolicyStatuses } from './get-employee-policy-statuses';

describe('getEmployeePolicyStatuses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.policyFindMany.mockResolvedValue([
      { id: 'pol_1', name: 'Access', signedBy: ['mem_emp', 'mem_other'] },
      { id: 'pol_2', name: 'Backup', signedBy: [] },
    ]);
  });

  it('returns nothing and reads no policies without policy:read', async () => {
    mocks.resolveUserPermissions.mockResolvedValue({ member: ['read'], app: ['read'] });

    const result = await getEmployeePolicyStatuses({
      orgId: 'org_1',
      employeeId: 'mem_emp',
      viewerRole: 'people-viewer',
    });

    expect(result).toBeNull();
    expect(mocks.policyFindMany).not.toHaveBeenCalled();
  });

  it('returns only id, name and signed state with policy:read', async () => {
    mocks.resolveUserPermissions.mockResolvedValue({ policy: ['read'], member: ['read'] });

    const result = await getEmployeePolicyStatuses({
      orgId: 'org_1',
      employeeId: 'mem_emp',
      viewerRole: 'admin',
    });

    expect(result).toEqual([
      { id: 'pol_1', name: 'Access', isSigned: true },
      { id: 'pol_2', name: 'Backup', isSigned: false },
    ]);
    expect(mocks.policyFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true, name: true, signedBy: true } }),
    );
  });
});

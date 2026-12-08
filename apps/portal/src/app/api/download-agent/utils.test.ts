import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  memberFindFirst: vi.fn(),
  organizationFindUnique: vi.fn(),
}));

vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: mocks.memberFindFirst },
    organization: { findUnique: mocks.organizationFindUnique },
  },
}));
vi.mock('@/utils/logger', () => ({ logger: vi.fn() }));

import { validateMemberAndOrg } from './utils';

type MemberWhere = { userId: string; organizationId: string; isActive?: boolean; deactivated?: boolean };

function mockMember({ isActive, deactivated }: { isActive: boolean; deactivated: boolean }) {
  mocks.memberFindFirst.mockImplementation(async ({ where }: { where: MemberWhere }) => {
    if (where.isActive !== undefined && where.isActive !== isActive) return null;
    if (where.deactivated !== undefined && where.deactivated !== deactivated) return null;
    return { id: 'mem_1', userId: where.userId, organizationId: where.organizationId };
  });
}

describe('validateMemberAndOrg', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.organizationFindUnique.mockResolvedValue({ id: 'org_1' });
  });

  it('returns the member for an active member', async () => {
    mockMember({ isActive: true, deactivated: false });
    await expect(validateMemberAndOrg('user_1', 'org_1')).resolves.toMatchObject({ id: 'mem_1' });
  });

  it('rejects a deactivated member', async () => {
    mockMember({ isActive: true, deactivated: true });
    await expect(validateMemberAndOrg('user_1', 'org_1')).resolves.toBeNull();
  });

  it('rejects an inactive member who is not deactivated', async () => {
    mockMember({ isActive: false, deactivated: false });
    await expect(validateMemberAndOrg('user_1', 'org_1')).resolves.toBeNull();
  });
});

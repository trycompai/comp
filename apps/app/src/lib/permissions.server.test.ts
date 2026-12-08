import {
  INACTIVE,
  OFFBOARDED,
  findFirstOverMembership,
  storedMembership,
} from '@/test-utils/mocks/stored-membership';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSession, memberFindFirst, organizationRoleFindMany } = vi.hoisted(() => ({
  getSession: vi.fn(),
  memberFindFirst: vi.fn(),
  organizationRoleFindMany: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/utils/auth', () => ({ auth: { api: { getSession } } }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: memberFindFirst },
    organizationRole: { findMany: organizationRoleFindMany },
  },
}));

import {
  requireApiPermission,
  requireRoutePermission,
  resolveAuditorViewAccess,
  resolveCurrentUserPermissions,
} from './permissions.server';

const ORG = 'org_1';

function storeMembership(flags: { role?: string; deactivated: boolean; isActive: boolean }) {
  memberFindFirst.mockImplementation(
    findFirstOverMembership(storedMembership({ organizationId: ORG, ...flags })),
  );
}

const apiRequest = () => new Request('http://localhost/api/anything');

// The People Status dropdown sets only `isActive: false` and leaves
// `deactivated` false, so every lookup must check both flags.
describe('membership lookups in permissions.server', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({
      user: { id: 'usr_1' },
      session: { activeOrganizationId: ORG },
    });
    organizationRoleFindMany.mockResolvedValue([]);
  });

  it('resolves permissions for an active member', async () => {
    storeMembership({ deactivated: false, isActive: true });
    await expect(resolveCurrentUserPermissions(ORG)).resolves.not.toBeNull();
  });

  it('allows an active member through requireRoutePermission', async () => {
    storeMembership({ deactivated: false, isActive: true });
    await expect(requireRoutePermission('people', ORG)).resolves.toBeUndefined();
  });

  it('returns the context from requireApiPermission for an active member', async () => {
    storeMembership({ deactivated: false, isActive: true });
    const result = await requireApiPermission(apiRequest(), 'risk', 'update');
    expect(result).toEqual(expect.objectContaining({ organizationId: ORG, userId: 'usr_1' }));
  });

  it.each([
    ['an Inactive', INACTIVE],
    ['an offboarded', OFFBOARDED],
  ])('refuses %s member everywhere', async (_label, flags) => {
    storeMembership(flags);

    await expect(resolveCurrentUserPermissions(ORG)).resolves.toBeNull();
    await expect(resolveAuditorViewAccess(ORG)).resolves.toBeNull();
    await expect(requireRoutePermission('people', ORG)).rejects.toThrow(
      'NEXT_REDIRECT:/no-access',
    );
    const result = await requireApiPermission(apiRequest(), 'risk', 'update');
    expect(result).toBeInstanceOf(Response);
    expect(result instanceof Response && result.status).toBe(403);
  });
});

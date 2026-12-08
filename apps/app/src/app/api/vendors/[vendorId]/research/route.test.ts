import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireApiPermission = vi.fn();
const memberFindFirst = vi.fn();
const organizationFindUnique = vi.fn();
const vendorFindFirst = vi.fn();
const trigger = vi.fn();
const limit = vi.fn();

const vendors = [
  { id: 'vnd_own', organizationId: 'org_1', website: 'https://vendor.example' },
  { id: 'vnd_other', organizationId: 'org_2', website: 'https://other.example' },
  { id: 'vnd_nosite', organizationId: 'org_1', website: null },
];

vi.mock('@/env.mjs', () => ({
  env: { UPSTASH_REDIS_REST_URL: 'https://redis.test', UPSTASH_REDIS_REST_TOKEN: 'token' },
}));
vi.mock('@trycompai/kv', () => ({ client: {} }));
vi.mock('@upstash/ratelimit', () => ({
  Ratelimit: Object.assign(
    vi.fn(function () {
      return { limit: (...args: unknown[]) => limit(...args) };
    }),
    { slidingWindow: vi.fn() },
  ),
}));
vi.mock('@/lib/permissions.server', () => ({
  requireApiPermission: (...args: unknown[]) => requireApiPermission(...args),
}));
vi.mock('@trigger.dev/sdk', () => ({
  tasks: { trigger: (...args: unknown[]) => trigger(...args) },
}));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: (...args: unknown[]) => memberFindFirst(...args) },
    organization: { findUnique: (...args: unknown[]) => organizationFindUnique(...args) },
    vendor: {
      findFirst: async (args: { where: { id: string; organizationId: string } }) => {
        vendorFindFirst(args);
        return (
          vendors.find(
            (v) => v.id === args.where.id && v.organizationId === args.where.organizationId,
          ) ?? null
        );
      },
    },
  },
}));

const { POST } = await import('./route');

const call = (vendorId: string) =>
  POST(new NextRequest(`http://localhost/api/vendors/${vendorId}/research`, { method: 'POST' }), {
    params: Promise.resolve({ vendorId }),
  });

const grant = (permissions: Record<string, string[]>) =>
  requireApiPermission.mockResolvedValue({ organizationId: 'org_1', userId: 'usr_1', permissions });

describe('POST /api/vendors/[vendorId]/research', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    grant({ vendor: ['create', 'read'] });
    memberFindFirst.mockResolvedValue({ isActive: true });
    organizationFindUnique.mockResolvedValue({ hasAccess: true });
    limit.mockResolvedValue({ success: true });
    trigger.mockResolvedValue({ id: 'run_1' });
  });

  it('researches the website stored on the caller’s own vendor', async () => {
    const res = await call('vnd_own');

    expect(res.status).toBe(200);
    expect(requireApiPermission).toHaveBeenCalledWith(expect.anything(), 'vendor', 'create');
    expect(trigger).toHaveBeenCalledWith(
      'research-vendor',
      { website: 'https://vendor.example' },
      { tags: ['org_1'] },
    );
  });

  it.each([
    [
      'a caller refused by the permission check',
      () =>
        requireApiPermission.mockResolvedValue(
          NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
        ),
      403,
    ],
    ['a role with vendor:create but not vendor:read', () => grant({ vendor: ['create'] }), 403],
    ['an Inactive membership', () => memberFindFirst.mockResolvedValue({ isActive: false }), 403],
    [
      'an organization without access',
      () => organizationFindUnique.mockResolvedValue({ hasAccess: false }),
      403,
    ],
  ])('refuses %s without starting a run', async (_label, arrange, status) => {
    arrange();

    const res = await call('vnd_own');

    expect(res.status).toBe(status);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('does not research another organization’s vendor', async () => {
    const res = await call('vnd_other');

    expect(res.status).toBe(404);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('rejects a vendor without a website', async () => {
    const res = await call('vnd_nosite');

    expect(res.status).toBe(400);
    expect(trigger).not.toHaveBeenCalled();
  });

  it('rate-limits per organization', async () => {
    limit.mockResolvedValue({ success: false });

    const res = await call('vnd_own');

    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith('org_1');
    expect(trigger).not.toHaveBeenCalled();
  });
});

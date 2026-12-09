import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockFindMany, mockGetAllFlags } = vi.hoisted(() => ({
  mockFindMany: vi.fn(),
  mockGetAllFlags: vi.fn(),
}));

vi.mock('@db/server', () => ({
  db: { organizationFeatureFlag: { findMany: mockFindMany } },
}));

vi.mock('posthog-node', () => ({
  PostHog: class {
    getAllFlags = mockGetAllFlags;
  },
}));

import { getFeatureFlags } from './posthog';

describe('getFeatureFlags', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
    process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://us.i.posthog.com';
    // Simulates a group property written with the public key: only on when groups are passed.
    mockGetAllFlags.mockImplementation(
      async (_id: string, opts?: { groups?: Record<string, string> }) =>
        opts?.groups ? { 'is-timeline-enabled': true } : { 'is-timeline-enabled': false },
    );
    mockFindMany.mockResolvedValue([]);
  });

  it('ignores PostHog organization group properties without a database row', async () => {
    const flags = await getFeatureFlags('usr_1', { groups: { organization: 'org_1' } });
    expect(flags['is-timeline-enabled']).toBe(false);
    expect(mockGetAllFlags).toHaveBeenCalledWith('usr_1');
  });

  it('enables a flag from the organization database row', async () => {
    mockFindMany.mockResolvedValue([{ flagKey: 'is-timeline-enabled', enabled: true }]);
    const flags = await getFeatureFlags('usr_1', { groups: { organization: 'org_1' } });
    expect(flags['is-timeline-enabled']).toBe(true);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: 'org_1' } }),
    );
  });

  it('lets a disabled database row override a PostHog true', async () => {
    mockGetAllFlags.mockResolvedValue({ 'is-timeline-enabled': true });
    mockFindMany.mockResolvedValue([{ flagKey: 'is-timeline-enabled', enabled: false }]);
    const flags = await getFeatureFlags('usr_1', { groups: { organization: 'org_1' } });
    expect(flags['is-timeline-enabled']).toBe(false);
  });

  it('does not query the database without an organization', async () => {
    await getFeatureFlags('usr_1');
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

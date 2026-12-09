import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_PERMISSIONS,
  mockHasPermission,
  setMockPermissions,
} from '@/test-utils/mocks/permissions';

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ permissions: {}, hasPermission: mockHasPermission }),
}));

vi.mock('next/navigation', () => ({
  useParams: vi.fn(() => ({ orgId: 'org-1', policyId: 'pol-1' })),
}));

vi.mock('../hooks/usePolicy', () => ({
  usePolicy: () => ({ addControlMappings: vi.fn(), removeControlMapping: vi.fn() }),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const mockGet = vi.fn();
vi.mock('@/lib/api-client', () => ({
  apiClient: { get: (...args: unknown[]) => mockGet(...args) },
}));

const swrKeys: unknown[] = [];
vi.mock('swr', () => ({
  default: (key: unknown, _fetcher: unknown, options: { fallbackData: unknown }) => {
    swrKeys.push(key);
    return { data: key ? options.fallbackData : undefined, mutate: vi.fn() };
  },
}));

import { PolicyControlMappings } from './PolicyControlMappings';

const control = {
  id: 'ctl-1',
  name: 'Access Control',
  description: null,
  frameworks: [],
};

describe('PolicyControlMappings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    swrKeys.length = 0;
  });

  it('shows mapped controls to a viewer with control:read', () => {
    setMockPermissions(ADMIN_PERMISSIONS);

    render(
      <PolicyControlMappings
        mappedControls={[control]}
        allControls={[control]}
        isPendingApproval={false}
      />,
    );

    expect(screen.getByText('Access Control')).toBeInTheDocument();
    expect(swrKeys[0]).toEqual(['/v1/policies/pol-1/controls', 'org-1']);
  });

  it('skips the controls fetch and shows a read-only notice without control:read', () => {
    setMockPermissions({ policy: ['read', 'update'] });

    render(
      <PolicyControlMappings mappedControls={[]} allControls={[]} isPendingApproval={false} />,
    );

    expect(swrKeys.every((key) => key === null)).toBe(true);
    expect(mockGet).not.toHaveBeenCalled();
    expect(screen.getByText(/permission to view controls/)).toBeInTheDocument();
    expect(screen.queryByText('Link control')).not.toBeInTheDocument();
  });
});

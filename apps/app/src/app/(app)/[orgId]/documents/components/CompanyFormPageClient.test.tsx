import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_PERMISSIONS,
  NO_PERMISSIONS,
  mockHasPermission,
  setMockPermissions,
} from '@/test-utils/mocks/permissions';

const swrState = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ permissions: {}, hasPermission: mockHasPermission }),
}));

vi.mock('swr', () => ({
  default: vi.fn(() => ({ data: swrState.data, isLoading: false, error: null, mutate: vi.fn() })),
  useSWRConfig: () => ({ mutate: vi.fn() }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function passthroughModule() {
  const Passthrough = ({ children, title, actions }: Record<string, ReactNode>) => (
    <div>
      {title}
      {actions}
      {children}
    </div>
  );
  return new Proxy(
    {},
    {
      has: () => true,
      get: (_target, prop) => (prop === 'then' ? undefined : Passthrough),
    },
  );
}

vi.mock('@trycompai/design-system', () => passthroughModule());
vi.mock('@trycompai/design-system/icons', () => passthroughModule());
vi.mock('@trycompai/ui/dialog', () => passthroughModule());
vi.mock('@trycompai/ui/select', () => passthroughModule());

import { CompanyFormPageClient } from './CompanyFormPageClient';

const submissionData = {
  form: {},
  total: 1,
  submissions: [
    {
      id: 'sub_1',
      submittedAt: '2026-01-01T00:00:00.000Z',
      status: 'pending',
      data: {},
      submittedBy: { name: 'Jane', email: 'jane@example.com' },
    },
  ],
};

describe('CompanyFormPageClient permission gating', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    swrState.data = undefined;
  });

  it('shows New Submission for an admin', () => {
    setMockPermissions(ADMIN_PERMISSIONS);
    render(<CompanyFormPageClient organizationId="org-1" formType="penetration-test" />);
    expect(screen.getByText('New Submission')).toBeInTheDocument();
  });

  it('hides New Submission without permissions', () => {
    setMockPermissions(NO_PERMISSIONS);
    render(<CompanyFormPageClient organizationId="org-1" formType="access-request" />);
    expect(screen.queryByText('New Submission')).not.toBeInTheDocument();
  });

  it('hides New Submission on a company form for a portal-only role', () => {
    setMockPermissions({ portal: ['read', 'update'] });
    render(<CompanyFormPageClient organizationId="org-1" formType="penetration-test" />);
    expect(screen.queryByText('New Submission')).not.toBeInTheDocument();
  });

  it('shows New Submission on a company form for an evidence:create custom role', () => {
    setMockPermissions({ evidence: ['create'] });
    render(<CompanyFormPageClient organizationId="org-1" formType="penetration-test" />);
    expect(screen.getByText('New Submission')).toBeInTheDocument();
  });

  it('shows New Submission on a portal form for a portal-only role', () => {
    setMockPermissions({ portal: ['read', 'update'] });
    render(<CompanyFormPageClient organizationId="org-1" formType="access-request" />);
    expect(screen.getByText('New Submission')).toBeInTheDocument();
  });

  it('shows Delete for a custom role with evidence:delete', () => {
    swrState.data = submissionData;
    setMockPermissions({ evidence: ['read', 'delete'] });
    render(<CompanyFormPageClient organizationId="org-1" formType="penetration-test" />);
    expect(screen.getAllByText('Delete')).toHaveLength(2);
  });

  it('hides Delete without evidence:delete', () => {
    swrState.data = submissionData;
    setMockPermissions({ evidence: ['read', 'create'] });
    render(<CompanyFormPageClient organizationId="org-1" formType="penetration-test" />);
    // Only the confirmation dialog's button remains; the row action is gone.
    expect(screen.getAllByText('Delete')).toHaveLength(1);
  });
});

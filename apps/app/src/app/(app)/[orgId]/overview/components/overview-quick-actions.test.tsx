import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePublishAllPoliciesAction } from './overview-quick-actions';

const { mockRefresh } = vi.hoisted(() => ({
  mockRefresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRefresh,
  }),
  useParams: () => ({ orgId: 'org_page' }),
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('@/components/policies/PolicyAcknowledgmentInvalidationDialog', () => ({
  PolicyAcknowledgmentInvalidationDialog: ({
    acknowledgmentCount,
    open,
  }: {
    acknowledgmentCount: number;
    open: boolean;
  }) => (open ? <div data-testid="acknowledgment-dialog">{acknowledgmentCount}</div> : null),
}));

function PublishAllButton({ signedByCount = 0 }: { signedByCount?: number }) {
  const { handlePublishAllClick, isPublishing, publishAllPoliciesDialog } =
    usePublishAllPoliciesAction({
      unpublishedPolicies: [{ id: 'pol_1', signedByCount }],
    });

  return (
    <>
      <button disabled={isPublishing} onClick={handlePublishAllClick}>
        Publish All Policies
      </button>
      {publishAllPoliciesDialog}
    </>
  );
}

describe('usePublishAllPoliciesAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks duplicate no-warning publishes while the request is in flight', async () => {
    const user = userEvent.setup();
    let resolveFetch: () => void = () => {};
    const fetchPromise = new Promise<Response>((resolve) => {
      resolveFetch = () => resolve(new Response(null, { status: 200 }));
    });
    const fetchMock = vi.fn(() => fetchPromise);
    vi.stubGlobal('fetch', fetchMock);

    render(<PublishAllButton />);

    const publishButton = screen.getByRole('button', { name: /publish all policies/i });
    await user.dblClick(publishButton);

    expect(fetchMock).toHaveBeenCalledOnce();
    await waitFor(() => expect(publishButton).toBeDisabled());

    resolveFetch();

    await waitFor(() => expect(mockRefresh).toHaveBeenCalledOnce());
    await waitFor(() => expect(publishButton).not.toBeDisabled());
  });

  it('warns before publishing a previously acknowledged draft from the narrowed summary', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublishAllButton signedByCount={3} />);
    await user.click(screen.getByRole('button', { name: /publish all policies/i }));

    expect(screen.getByTestId('acknowledgment-dialog')).toHaveTextContent('3');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('publishes in the organization of the page URL', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    render(<PublishAllButton />);
    await user.click(screen.getByRole('button', { name: /publish all policies/i }));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/policies/publish-all',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-url-organization-id': 'org_page' }),
      }),
    );
  });
});

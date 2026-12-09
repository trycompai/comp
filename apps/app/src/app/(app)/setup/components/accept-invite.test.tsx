import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { post, toastError } = vi.hoisted(() => ({ post: vi.fn(), toastError: vi.fn() }));

vi.mock('@/lib/api-client', () => ({ api: { post } }));
vi.mock('@/actions/organization/accept-invitation', () => ({ completeInvitation: {} }));
vi.mock('next-safe-action/hooks', () => ({
  useAction: () => ({ execute: vi.fn(), isPending: false }),
}));
vi.mock('@/utils/auth-client', () => ({ authClient: { organization: { setActive: vi.fn() } } }));
vi.mock('sonner', () => ({ toast: { error: toastError } }));

import { AcceptInvite } from './accept-invite';

describe('AcceptInvite', () => {
  const location = { href: 'http://app.test/invite/inv_1' };

  beforeEach(() => {
    post.mockReset();
    toastError.mockReset();
    location.href = 'http://app.test/invite/inv_1';
    vi.stubGlobal('location', location);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lets the invitee decline the invitation', async () => {
    post.mockResolvedValue({ data: { success: true }, status: 201 });
    render(<AcceptInvite inviteCode="inv_1" organizationName="Org A" />);

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    await waitFor(() => expect(location.href).toBe('/'));
    expect(post).toHaveBeenCalledWith('/v1/auth/invitations/inv_1/decline');
  });

  it('stays on the page and reports a failed decline', async () => {
    post.mockResolvedValue({ error: 'Not found', status: 404 });
    render(<AcceptInvite inviteCode="inv_1" organizationName="Org A" />);

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Failed to decline invitation'));
    expect(location.href).toBe('http://app.test/invite/inv_1');
  });
});

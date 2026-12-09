import { describe, expect, it } from 'vitest';
import { resolveInviteRedirect } from './invite-redirect';

const invitation = { id: 'inv_a' };

describe('resolveInviteRedirect', () => {
  // A user active in org B with an invitation from org A keeps loading org B.
  it('never redirects a user who has an active organization', () => {
    expect(
      resolveInviteRedirect({
        me: { organizations: [{ id: 'org_b' }], pendingInvitation: invitation },
        path: '/org_b/overview',
      }),
    ).toBeNull();
  });

  it('routes a user without an organization to the invitation', () => {
    expect(
      resolveInviteRedirect({
        me: { organizations: [], pendingInvitation: invitation },
        path: '/setup',
      }),
    ).toBe('/invite/inv_a');
  });

  it('does not redirect when already on the invitation', () => {
    expect(
      resolveInviteRedirect({
        me: { organizations: [], pendingInvitation: invitation },
        path: '/invite/inv_a',
      }),
    ).toBeNull();
  });

  // A declined invitation is no longer returned as pendingInvitation.
  it('does nothing without a pending invitation', () => {
    expect(
      resolveInviteRedirect({
        me: { organizations: [], pendingInvitation: null },
        path: '/setup',
      }),
    ).toBeNull();
  });
});

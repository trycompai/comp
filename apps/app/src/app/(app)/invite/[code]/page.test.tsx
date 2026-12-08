import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSession, invitationFindFirst, memberFindFirst, redirect } = vi.hoisted(() => ({
  getSession: vi.fn(),
  invitationFindFirst: vi.fn(),
  memberFindFirst: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock('@/utils/auth', () => ({ auth: { api: { getSession } } }));
vi.mock('@db/server', () => ({
  db: {
    invitation: { findFirst: invitationFindFirst },
    member: { findFirst: memberFindFirst },
  },
}));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/components/onboarding/OnboardingLayout', () => ({
  OnboardingLayout: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../setup/components/accept-invite', () => ({
  AcceptInvite: () => 'accept-invite',
}));
vi.mock('./components/InviteNotMatchCard', () => ({ InviteNotMatchCard: () => null }));
vi.mock('./components/InviteStatusCard', () => ({ InviteStatusCard: () => null }));

import { AcceptInvite } from '../../setup/components/accept-invite';
import InvitePage from './page';

const DAY_MS = 24 * 60 * 60 * 1000;

function storeInvitation(overrides: { status?: string; expiresAt?: Date } = {}) {
  invitationFindFirst.mockResolvedValue({
    id: 'inv_1',
    email: 'user@example.com',
    organizationId: 'org_1',
    status: 'pending',
    expiresAt: new Date(Date.now() + DAY_MS),
    organization: { id: 'org_1', name: 'Org' },
    ...overrides,
  });
}

function render() {
  return InvitePage({ params: Promise.resolve({ code: 'inv_1' }) });
}

/** Whether the rendered tree contains the Accept button component. */
function offersAccept(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(offersAccept);
  if ('type' in node && node.type === AcceptInvite) return true;
  const props = 'props' in node ? node.props : null;
  return !!props && typeof props === 'object' && 'children' in props && offersAccept(props.children);
}

describe('InvitePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({ user: { id: 'user_1', email: 'user@example.com' } });
    memberFindFirst.mockResolvedValue(null);
  });

  it('offers Accept for a pending, unexpired invitation to the signed-in email', async () => {
    storeInvitation();
    expect(offersAccept(await render())).toBe(true);
  });

  it('does not offer Accept for a pending invitation past expiresAt', async () => {
    storeInvitation({ expiresAt: new Date(Date.now() - DAY_MS) });
    expect(offersAccept(await render())).toBe(false);
  });

  it('only redirects an accepted invitation into the org for an active member', async () => {
    storeInvitation({ status: 'accepted' });

    await render();

    expect(memberFindFirst).toHaveBeenCalledWith({
      where: { userId: 'user_1', organizationId: 'org_1', deactivated: false, isActive: true },
    });
    expect(redirect).not.toHaveBeenCalled();
  });
});

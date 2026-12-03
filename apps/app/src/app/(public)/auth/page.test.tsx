import { vi } from 'vitest';

const mockLoginForm = vi.hoisted(() => vi.fn());

// Mock the auth module before importing the page so getSession is controllable.
vi.mock('@/utils/auth', async () => {
  const { mockAuth } = await import('@/test-utils/mocks/auth');
  return { auth: mockAuth };
});

// env.mjs validates required server env vars at import time. The page redirects
// before reading any of them, so a stub keeps the test hermetic.
vi.mock('@/env.mjs', () => ({ env: {} }));

// Avoid pulling the client sign-in component graph (authClient, lucide, etc.)
// into the test; the rendered props are what the resume tests need.
vi.mock('@/components/login-form', () => ({
  LoginForm: (props: { inviteCode?: string; oauthResumePath?: string }) => {
    mockLoginForm(props);
    return null;
  },
}));

import { createMockSession, createMockUser, mockAuthApi } from '@/test-utils/mocks/auth';
import { render } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it } from 'vitest';
import Page from './page';

const mockRedirect = vi.mocked(redirect);

const SIGNED_HANDLE = {
  client_id: 'client_1',
  redirect_uri: 'https://client.example.com/cb',
  response_type: 'code',
  scope: 'openid profile',
  state: 'xyz',
  exp: '1764800000',
  ba_iat: '1764796400000',
  ba_param: [
    'ba_iat',
    'client_id',
    'exp',
    'redirect_uri',
    'response_type',
    'scope',
    'sig',
    'state',
  ],
  sig: 'signature',
};

const getRenderedLoginForm = (): { inviteCode?: string; oauthResumePath?: string } => {
  const [props] = mockLoginForm.mock.calls[0] as [
    { inviteCode?: string; oauthResumePath?: string },
  ];
  return props;
};

describe('Auth page invite routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The real Next.js redirect() throws to halt rendering. Emulate that so
    // execution stops at the first redirect and we can assert its target.
    mockRedirect.mockImplementation((url: string) => {
      throw new Error(`REDIRECT:${url}`);
    });
  });

  it('routes an authenticated invitee with an active org to the invite flow (not onboarding)', async () => {
    // Regression: an auditor who already has a Comp AI session with an active
    // org clicks an invite link. Previously this redirected to /setup and the
    // invite code was discarded, dumping them into the onboarding wizard.
    mockAuthApi.getSession.mockResolvedValue({
      session: createMockSession({ activeOrganizationId: 'org_existing' }),
      user: createMockUser({ email: 'auditor@example.com' }),
    });

    await expect(
      Page({ searchParams: Promise.resolve({ inviteCode: 'inv_abc123' }) }),
    ).rejects.toThrow('REDIRECT:/invite/inv_abc123');

    expect(mockRedirect).toHaveBeenCalledWith('/invite/inv_abc123');
    expect(mockRedirect).not.toHaveBeenCalledWith('/setup');
  });

  it('still sends an authenticated user without an invite code to home', async () => {
    mockAuthApi.getSession.mockResolvedValue({
      session: createMockSession({ activeOrganizationId: 'org_existing' }),
      user: createMockUser(),
    });

    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow('REDIRECT:/');

    expect(mockRedirect).toHaveBeenCalledWith('/');
  });
});

describe('Auth page hosted-MCP OAuth resume', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthApi.getSession.mockResolvedValue(null);
  });

  it('tells the sign-in to resume the pending authorization it was opened with', async () => {
    render(await Page({ searchParams: Promise.resolve(SIGNED_HANDLE) }));

    const { oauthResumePath } = getRenderedLoginForm();
    expect(oauthResumePath?.startsWith('/api/auth/oauth2/authorize?')).toBe(true);

    const params = new URLSearchParams(oauthResumePath?.split('?')[1] ?? '');
    expect(params.get('client_id')).toBe('client_1');
    expect(params.get('state')).toBe('xyz');
    expect(params.has('sig')).toBe(false);
    expect(params.has('exp')).toBe(false);
    expect(params.has('ba_iat')).toBe(false);
    expect(params.has('ba_param')).toBe(false);
  });

  it('has no resume path on an ordinary login page', async () => {
    render(await Page({ searchParams: Promise.resolve({ inviteCode: 'inv_abc123' }) }));

    const props = getRenderedLoginForm();
    expect(props.oauthResumePath).toBeUndefined();
    expect(props.inviteCode).toBe('inv_abc123');
  });
});

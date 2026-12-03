import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockPost = vi.fn();

vi.mock('@/lib/api-client', () => ({
  apiClient: { post: (...args: unknown[]) => mockPost(...args) },
}));

import { ConsentForm } from './ConsentForm';

const CONSENT = {
  clientName: 'Client App',
  redirectUri: 'https://client.example.com/callback',
  scopes: ['openid', 'profile'],
};

const SIGNED_REQUEST = { kind: 'signed' as const, oauthQuery: 'client_id=client_1&sig=signature' };
const LEGACY_REQUEST = { kind: 'code' as const, consentCode: 'code_1' };

describe('ConsentForm', () => {
  const originalLocation = window.location;
  const mockAssign = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign: mockAssign },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('shows the app name and where access will be sent', () => {
    render(<ConsentForm request={SIGNED_REQUEST} consent={CONSENT} />);

    expect(
      screen.getByRole('heading', { name: 'Allow Client App to access your account?' }),
    ).toBeInTheDocument();
    expect(screen.getByText('client.example.com')).toBeInTheDocument();
    expect(screen.getByText(CONSENT.redirectUri)).toBeInTheDocument();
  });

  it.each([
    ['Allow', true],
    ['Deny', false],
  ])('submits %s with the signed query and follows the 1.7 url', async (label, accept) => {
    const url = `${CONSENT.redirectUri}?code=abc&state=xyz`;
    mockPost.mockResolvedValue({ data: { redirect: true, url }, status: 200 });
    render(<ConsentForm request={SIGNED_REQUEST} consent={CONSENT} />);

    fireEvent.click(screen.getByRole('button', { name: label }));

    await waitFor(() => expect(mockAssign).toHaveBeenCalledWith(url));
    expect(mockPost).toHaveBeenCalledWith('/api/auth/oauth2/consent', {
      accept,
      oauth_query: SIGNED_REQUEST.oauthQuery,
    });
  });

  it.each([
    ['Allow', true],
    ['Deny', false],
  ])('submits %s with the consent code and follows the 1.6 redirectURI', async (label, accept) => {
    const redirectURI = `${CONSENT.redirectUri}?code=abc&state=xyz`;
    mockPost.mockResolvedValue({ data: { redirectURI }, status: 200 });
    render(<ConsentForm request={LEGACY_REQUEST} consent={CONSENT} />);

    fireEvent.click(screen.getByRole('button', { name: label }));

    await waitFor(() => expect(mockAssign).toHaveBeenCalledWith(redirectURI));
    expect(mockPost).toHaveBeenCalledWith('/api/auth/oauth2/consent', {
      accept,
      consent_code: LEGACY_REQUEST.consentCode,
    });
  });

  it.each([
    ['the request fails', { error: 'HTTP 401', status: 401 }],
    [
      'the redirect is not a supported URL',
      { data: { redirect: true, url: 'data:text/plain,x' }, status: 200 },
    ],
    ['the response carries no redirect', { data: { redirect: true }, status: 200 }],
  ])('shows an error and stays on the page when %s', async (_label, response) => {
    mockPost.mockResolvedValue(response);
    render(<ConsentForm request={SIGNED_REQUEST} consent={CONSENT} />);

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    expect(await screen.findByText(/could not be completed/)).toBeInTheDocument();
    expect(mockAssign).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Allow' })).not.toBeDisabled();
  });
});

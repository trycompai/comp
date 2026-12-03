import type { SearchParams } from '@/utils/oauth-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGet = vi.fn();

vi.mock('@/lib/api-server', () => ({
  serverApi: { get: (...args: unknown[]) => mockGet(...args) },
}));

vi.mock('./components/ConsentForm', () => ({
  ConsentForm: ({
    request,
    consent,
  }: {
    request: { kind: string };
    consent: { clientName: string };
  }) => <div>{`form:${request.kind}:${consent.clientName}`}</div>,
}));

import OAuthConsentPage from './page';

const SIGNED_HANDLE = {
  client_id: 'client_1',
  redirect_uri: 'https://client.example.com/cb',
  state: 'xyz',
  exp: '1764800000',
  ba_iat: '1764796400000',
  ba_param: ['ba_iat', 'client_id', 'exp', 'redirect_uri', 'sig', 'state'],
  sig: 'signature',
};

const CONSENT = { clientName: 'Client App', redirectUri: 'https://client.example.com/cb' };

const renderPage = async (searchParams: SearchParams) =>
  render(await OAuthConsentPage({ searchParams: Promise.resolve(searchParams) }));

describe('OAuthConsentPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads the pending authorization from the signed query of a 1.7 redirect', async () => {
    mockGet.mockResolvedValue({ data: CONSENT, status: 200 });

    await renderPage(SIGNED_HANDLE);

    const [endpoint] = mockGet.mock.calls[0] as [string];
    expect(endpoint.startsWith('/v1/auth/oauth-consent?oauth_query=')).toBe(true);
    const oauthQuery = new URLSearchParams(endpoint.split('?')[1]).get('oauth_query') ?? '';
    expect(new URLSearchParams(oauthQuery).get('client_id')).toBe('client_1');
    expect(new URLSearchParams(oauthQuery).get('sig')).toBe('signature');
    expect(screen.getByText('form:signed:Client App')).toBeInTheDocument();
  });

  it('loads the pending authorization from the consent code of a 1.6 redirect', async () => {
    mockGet.mockResolvedValue({ data: CONSENT, status: 200 });

    await renderPage({ consent_code: 'code 1', client_id: 'other' });

    expect(mockGet).toHaveBeenCalledWith('/v1/auth/oauth-consent?consent_code=code%201');
    expect(screen.getByText('form:code:Client App')).toBeInTheDocument();
  });

  it('shows a generic message when the API does not return the authorization', async () => {
    mockGet.mockResolvedValue({ error: 'Not Found', status: 404 });

    await renderPage(SIGNED_HANDLE);

    expect(screen.getByText('This request is no longer valid')).toBeInTheDocument();
    expect(screen.queryByText(/^form:/)).not.toBeInTheDocument();
  });

  it('refuses a request that carries both handles without calling the API', async () => {
    await renderPage({ ...SIGNED_HANDLE, consent_code: 'code_1' });

    expect(mockGet).not.toHaveBeenCalled();
    expect(screen.getByText('This request is no longer valid')).toBeInTheDocument();
  });

  it.each([
    { label: 'no handle', searchParams: {} },
    { label: 'a repeated consent code', searchParams: { consent_code: ['a', 'b'] } },
    {
      label: 'authorize parameters without a signature',
      searchParams: { client_id: 'client_1' },
    },
  ])('does not call the API for $label', async ({ searchParams }) => {
    await renderPage(searchParams);

    expect(mockGet).not.toHaveBeenCalled();
    expect(screen.getByText('This request is no longer valid')).toBeInTheDocument();
  });
});

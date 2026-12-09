import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({ useSearchParams: () => searchParams }));
vi.mock('@/app/lib/auth-client', () => ({
  useSession: () => ({ data: { user: { email: 'jane@example.com' } } }),
}));

vi.mock('@trycompai/design-system/icons', () => ({ CheckmarkFilled: () => null }));

import DeviceCallbackPage from './page';

const fetchMock = vi.fn();
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

function jsonResponse(body: object) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  searchParams.set('state', '9f2c1b7a4d3e5f60718293a4b5c6d7e8');
  searchParams.set('callback_port', '54321');
  searchParams.set('code_challenge', CHALLENGE);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // The design system's Spinner is compiled from source with the classic JSX runtime here.
  vi.stubGlobal('React', React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DeviceCallbackPage', () => {
  // Anyone can link a signed-in user here; loading the page must not mint a login.
  it('requests nothing on load and shows the verification code', async () => {
    render(<DeviceCallbackPage />);

    expect(await screen.findByText('226A-8375-6996')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Authorize' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requests consent then the code only after the user authorizes', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ consent_token: 'consent-1' }))
      .mockResolvedValueOnce(
        jsonResponse({ code: 'code-1', state: 'agent-state', callback_port: 54321 }),
      );
    render(<DeviceCallbackPage />);
    await screen.findByText('226A-8375-6996');

    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/v1\/device-agent\/auth-consent$/);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      callback_port: 54321,
      state: '9f2c1b7a4d3e5f60718293a4b5c6d7e8',
      code_challenge: CHALLENGE,
    });
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/v1\/device-agent\/auth-code$/);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ consent_token: 'consent-1' });
  });

  it('shares nothing when the user cancels', async () => {
    render(<DeviceCallbackPage />);
    await screen.findByText('226A-8375-6996');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText(/Nothing was shared/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The agent waits on its localhost callback; it must hear about the cancel at once.
  it('tells the agent the sign-in was cancelled', async () => {
    const location = { href: 'http://portal.test/auth/device-callback' };
    vi.stubGlobal('location', location);
    render(<DeviceCallbackPage />);
    await screen.findByText('226A-8375-6996');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(location.href).toBe(
      'http://127.0.0.1:54321/auth-callback?state=9f2c1b7a4d3e5f60718293a4b5c6d7e8&error=cancelled',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The agent listens on 127.0.0.1 only; `localhost` may resolve to [::1], where another
  // process can hold the same port.
  it('redirects the code to the loopback address the agent binds', async () => {
    const location = { href: 'http://portal.test/auth/device-callback' };
    vi.stubGlobal('location', location);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ consent_token: 'consent-1' }))
      .mockResolvedValueOnce(
        jsonResponse({ code: 'code-1', state: 'agent-state', callback_port: 54321 }),
      );
    render(<DeviceCallbackPage />);
    await screen.findByText('226A-8375-6996');

    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }));

    await waitFor(() =>
      expect(location.href).toBe(
        'http://127.0.0.1:54321/auth-callback?code=code-1&state=agent-state',
      ),
    );
  });

  // Agents released before proof of possession send no challenge; the API refuses them.
  it('asks the user to update an agent that sends no code challenge', async () => {
    searchParams.delete('code_challenge');
    render(<DeviceCallbackPage />);

    expect(await screen.findByText(/Update the Comp AI agent/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Authorize' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

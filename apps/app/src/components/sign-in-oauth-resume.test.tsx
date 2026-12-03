import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockMagicLink = vi.fn();
const mockSocial = vi.fn();

vi.mock('@/utils/auth-client', () => ({
  authClient: {
    signIn: {
      magicLink: (...args: unknown[]) => mockMagicLink(...args),
      social: (...args: unknown[]) => mockSocial(...args),
    },
  },
}));

import { GoogleSignIn } from './google-sign-in';
import { MagicLinkSignIn } from './magic-link';

const RESUME_PATH = '/api/auth/oauth2/authorize?client_id=client_1&sig=signature';
const APP_CALLBACK = `${window.location.origin}/`;

const magicLinkRequest = () => mockMagicLink.mock.calls[0][0] as { callbackURL: string };
const socialRequest = () => mockSocial.mock.calls[0][0] as { callbackURL: string };

const submitMagicLink = async () => {
  fireEvent.change(screen.getByPlaceholderText('name@example.com'), {
    target: { value: 'user@example.com' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Continue with email' }));
  await waitFor(() => expect(mockMagicLink).toHaveBeenCalledTimes(1));
};

describe('sign-in components resume a pending OAuth authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMagicLink.mockResolvedValue({ error: null });
    mockSocial.mockResolvedValue({ error: null });
  });

  it('sends the magic link back to the authorize endpoint', async () => {
    render(<MagicLinkSignIn oauthResumePath={RESUME_PATH} />);

    await submitMagicLink();

    expect(magicLinkRequest().callbackURL).toBe(RESUME_PATH);
  });

  it('keeps the app callback for an ordinary magic-link sign-in', async () => {
    render(<MagicLinkSignIn />);

    await submitMagicLink();

    expect(magicLinkRequest().callbackURL).toBe(APP_CALLBACK);
  });

  it('returns a social sign-in to the authorize endpoint', async () => {
    render(<GoogleSignIn oauthResumePath={RESUME_PATH} />);

    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));

    await waitFor(() => expect(mockSocial).toHaveBeenCalledTimes(1));
    expect(socialRequest().callbackURL).toBe(RESUME_PATH);
  });

  it('keeps the app callback for an ordinary social sign-in', async () => {
    render(<GoogleSignIn />);

    fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));

    await waitFor(() => expect(mockSocial).toHaveBeenCalledTimes(1));
    expect(socialRequest().callbackURL).toBe(APP_CALLBACK);
  });
});

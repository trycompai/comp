import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

import UnsubscribePage from './page';

class RedirectError extends Error {}

function render(searchParams: Record<string, string>) {
  return UnsubscribePage({ searchParams: Promise.resolve(searchParams) });
}

describe('UnsubscribePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(redirect).mockImplementation((url: string) => {
      throw new RedirectError(url);
    });
  });

  it('does not mint a token for an email supplied without one', async () => {
    await expect(render({ email: 'victim@corp.com' })).rejects.toThrow(RedirectError);

    expect(redirect).toHaveBeenCalledTimes(1);
    expect(redirect).toHaveBeenCalledWith('/');
  });

  it('forwards only the token the request already carried to the preferences page', async () => {
    await expect(render({ email: 'a+b@corp.com', token: 'emailed-token' })).rejects.toThrow(
      RedirectError,
    );

    expect(redirect).toHaveBeenCalledWith(
      '/unsubscribe/preferences?email=a%2Bb%40corp.com&token=emailed-token',
    );
  });
});

export type AuthCallbackResult =
  | { kind: 'code'; code: string }
  | { kind: 'cancelled' }
  | { kind: 'invalid'; message: string; endsFlow: boolean };

/**
 * Reads a request to the localhost `/auth-callback`. The portal sends either
 * `code` after the user authorizes, or `error=cancelled` when they cancel.
 * Both must carry this sign-in's `state`. A cancel with another state is
 * ignored, so a link someone sends cannot end a sign-in the user started.
 */
export function parseAuthCallback({
  url,
  expectedState,
}: {
  url: URL;
  expectedState: string;
}): AuthCallbackResult {
  const state = url.searchParams.get('state');
  const cancelled = url.searchParams.get('error') === 'cancelled';

  if (state !== expectedState) {
    return {
      kind: 'invalid',
      message: 'Invalid request. Please try signing in again.',
      endsFlow: !cancelled,
    };
  }
  if (cancelled) return { kind: 'cancelled' };

  const code = url.searchParams.get('code');
  if (!code) {
    return {
      kind: 'invalid',
      message: 'Missing authorization code. Please try signing in again.',
      endsFlow: true,
    };
  }
  return { kind: 'code', code };
}

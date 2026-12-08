/**
 * The verification code for a device sign-in, such as `226A-8375-6996`.
 *
 * The device agent shows the same code, derived from the same `state` and
 * callback port (see `packages/device-agent/src/main/sign-in-code.ts`), so the
 * user can check that the page they are about to authorize belongs to the
 * sign-in they started and not to a link someone sent them.
 */
export async function deviceSignInCode({
  state,
  callbackPort,
}: {
  state: string;
  callbackPort: number;
}): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${state}:${callbackPort}`),
  );
  const hex = Array.from(new Uint8Array(digest).slice(0, 6), (byte) =>
    byte.toString(16).padStart(2, '0'),
  )
    .join('')
    .toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8)}`;
}

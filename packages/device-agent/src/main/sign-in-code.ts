import { createHash } from 'node:crypto';

/**
 * The verification code for a browser sign-in, such as `226A-8375-6996`.
 *
 * The portal shows it on the page where the user authorizes the sign-in, and
 * this app shows it in its window, so the user can check that the page belongs
 * to the sign-in they started and not to a link someone sent them. It is derived
 * from `state` and the callback port, so the portal computes it from its own URL,
 * and a link that keeps the state but swaps in another port shows another code.
 * The same derivation is in `apps/portal/src/app/lib/device-sign-in-code.ts`;
 * both are checked against the same vector.
 */
export function deviceSignInCode({
  state,
  callbackPort,
}: {
  state: string;
  callbackPort: number;
}): string {
  const hex = createHash('sha256')
    .update(`${state}:${callbackPort}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8)}`;
}

let pendingSignInCode: string | null = null;
let signInCodeHandler: (code: string | null) => void = () => {};

/**
 * Called with the pending sign-in's verification code when its browser tab
 * opens, and with null once the browser's part is over.
 */
export function setSignInCodeHandler(handler: (code: string | null) => void): void {
  signInCodeHandler = handler;
}

export function getPendingSignInCode(): string | null {
  return pendingSignInCode;
}

export function setPendingSignInCode(code: string | null): void {
  pendingSignInCode = code;
  signInCodeHandler(code);
}

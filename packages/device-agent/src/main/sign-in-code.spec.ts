import { describe, expect, it, vi } from 'vitest';
import {
  deviceSignInCode,
  getPendingSignInCode,
  setPendingSignInCode,
  setSignInCodeHandler,
} from './sign-in-code';

const state = '9f2c1b7a4d3e5f60718293a4b5c6d7e8';

describe('deviceSignInCode', () => {
  // The portal derives the same code from the same inputs, and its test uses
  // this vector. It is the first 12 hex digits of
  // `printf %s 9f2c1b7a4d3e5f60718293a4b5c6d7e8:54321 | sha256sum` (226a83756996…).
  it('matches the vector shared with the portal', () => {
    expect(deviceSignInCode({ state, callbackPort: 54321 })).toBe('226A-8375-6996');
  });

  // A link that keeps the agent's state but names another port must not show
  // the code the agent shows, or the user would authorize a code for that port.
  it('changes when only the callback port changes', () => {
    expect(deviceSignInCode({ state, callbackPort: 54322 })).not.toBe('226A-8375-6996');
  });

  it('tells the handler when a code is pending and when it is withdrawn', () => {
    const handler = vi.fn();
    setSignInCodeHandler(handler);

    setPendingSignInCode('226A-8375-6996');
    expect(handler).toHaveBeenLastCalledWith('226A-8375-6996');
    expect(getPendingSignInCode()).toBe('226A-8375-6996');

    setPendingSignInCode(null);
    expect(handler).toHaveBeenLastCalledWith(null);
    expect(getPendingSignInCode()).toBeNull();
  });
});

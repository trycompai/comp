import { describe, expect, it } from 'vitest';
import { buildDeviceAuthRedirect } from './device-auth-redirect';

const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

describe('buildDeviceAuthRedirect', () => {
  it('forwards code_challenge to the device callback for email-code sign-in', () => {
    expect(
      buildDeviceAuthRedirect({
        device_auth: 'true',
        callback_port: '54321',
        state: 'abc',
        code_challenge: CHALLENGE,
      }),
    ).toBe(`/auth/device-callback?callback_port=54321&state=abc&code_challenge=${CHALLENGE}`);
  });

  it('builds no redirect without a code_challenge', () => {
    expect(
      buildDeviceAuthRedirect({ device_auth: 'true', callback_port: '54321', state: 'abc' }),
    ).toBeUndefined();
  });

  it('builds no redirect outside device sign-in', () => {
    expect(
      buildDeviceAuthRedirect({ callback_port: '54321', state: 'abc', code_challenge: CHALLENGE }),
    ).toBeUndefined();
  });
});

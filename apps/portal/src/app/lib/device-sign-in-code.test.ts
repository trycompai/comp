import { describe, expect, it } from 'vitest';
import { deviceSignInCode } from './device-sign-in-code';

describe('deviceSignInCode', () => {
  // The device agent derives the same code from the same inputs and uses this
  // vector. It is the first 12 hex digits of
  // `printf %s 9f2c1b7a4d3e5f60718293a4b5c6d7e8:54321 | sha256sum` (226a83756996…).
  it('matches the vector shared with the device agent', async () => {
    await expect(
      deviceSignInCode({ state: '9f2c1b7a4d3e5f60718293a4b5c6d7e8', callbackPort: 54321 }),
    ).resolves.toBe('226A-8375-6996');
  });

  // A leading zero byte would come out as one digit without padding.
  it('keeps leading zeros of each byte', async () => {
    // printf %s s1:54321 | sha256sum → da671816012c…, whose fifth byte is 0x01.
    await expect(deviceSignInCode({ state: 's1', callbackPort: 54321 })).resolves.toBe(
      'DA67-1816-012C',
    );
  });
});

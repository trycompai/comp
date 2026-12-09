import { UnauthorizedException } from '@nestjs/common';
import { DeviceAgentAuthService } from './device-agent-auth.service';
import { codeChallengeFor } from './device-auth-pkce';

jest.mock('@db', () => ({ db: {}, Prisma: {} }));

jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));

jest.mock('./device-agent-kv', () => ({
  deviceAgentRedisClient: {
    set: jest.fn().mockResolvedValue('OK'),
    getdel: jest.fn(),
  },
}));

jest.mock('./device-agent-session.helper', () => ({
  createDeviceAgentSession: jest.fn(),
}));

import { auth } from '../auth/auth.server';
import { deviceAgentRedisClient } from './device-agent-kv';
import { createDeviceAgentSession } from './device-agent-session.helper';

const mockKv = deviceAgentRedisClient as jest.Mocked<
  typeof deviceAgentRedisClient
>;
const mockCreateSession = createDeviceAgentSession as jest.MockedFunction<
  typeof createDeviceAgentSession
>;

const VERIFIER = 'v'.repeat(43) + 'erifier-held-only-by-the-agent';
const CHALLENGE = codeChallengeFor(VERIFIER);

describe('device sign-in proof of possession', () => {
  let service: DeviceAgentAuthService;
  const headers = new Headers({ cookie: 'session=abc' });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DeviceAgentAuthService();
    (auth.api.getSession as unknown as jest.Mock).mockResolvedValue({
      user: { id: 'user-1' },
      session: { id: 'ses_web' },
    });
    mockCreateSession.mockResolvedValue({
      sessionId: 'sess_new',
      token: 'tok_new',
      expiresAt: new Date(),
    });
  });

  it('carries the challenge from consent to the stored code', async () => {
    const { consent_token } = await service.recordAuthConsent({
      headers,
      state: 'agent-state',
      callbackPort: 54321,
      codeChallenge: CHALLENGE,
    });
    expect(mockKv.set).toHaveBeenCalledWith(
      `device-auth-consent:${consent_token}`,
      expect.objectContaining({ codeChallenge: CHALLENGE }),
      { ex: 60 },
    );

    (mockKv.getdel as jest.Mock).mockResolvedValueOnce({
      userId: 'user-1',
      state: 'agent-state',
      callbackPort: 54321,
      codeChallenge: CHALLENGE,
      createdAt: Date.now(),
    });
    const { code } = await service.generateAuthCode({
      headers,
      consentToken: consent_token,
    });
    expect(mockKv.set).toHaveBeenLastCalledWith(
      `device-auth:${code}`,
      expect.objectContaining({ userId: 'user-1', codeChallenge: CHALLENGE }),
      { ex: 120 },
    );
  });

  it('mints a session when the verifier matches the challenge', async () => {
    (mockKv.getdel as jest.Mock).mockResolvedValueOnce({
      userId: 'user-1',
      state: 's',
      codeChallenge: CHALLENGE,
      createdAt: Date.now(),
    });

    await expect(
      service.exchangeCode({ code: 'c', codeVerifier: VERIFIER }),
    ).resolves.toEqual({ session_token: 'tok_new', user_id: 'user-1' });
  });

  it('refuses a captured code presented without the matching verifier', async () => {
    (mockKv.getdel as jest.Mock).mockResolvedValueOnce({
      userId: 'user-1',
      state: 's',
      codeChallenge: CHALLENGE,
      createdAt: Date.now(),
    });

    await expect(
      service.exchangeCode({ code: 'c', codeVerifier: 'x'.repeat(43) }),
    ).rejects.toThrow(UnauthorizedException);
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('refuses a code stored without a challenge (agents before PKCE)', async () => {
    (mockKv.getdel as jest.Mock).mockResolvedValueOnce({
      userId: 'user-1',
      state: 's',
      createdAt: Date.now(),
    });

    await expect(
      service.exchangeCode({ code: 'c', codeVerifier: VERIFIER }),
    ).rejects.toThrow(UnauthorizedException);
    expect(mockCreateSession).not.toHaveBeenCalled();
  });
});

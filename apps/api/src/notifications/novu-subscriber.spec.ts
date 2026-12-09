import { createHmac } from 'node:crypto';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { db } from '@db';
import { SessionOnlyGuard } from '../auth/session-only.guard';
import type { AuthContext } from '../auth/types';
import { NovuSubscriberController } from './novu-subscriber.controller';
import { NovuSubscriberService } from './novu-subscriber.service';

jest.mock('../auth/auth.server', () => ({ auth: { api: {} } }));
jest.mock('@trycompai/auth', () => ({
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
}));
jest.mock('@db', () => ({ db: { member: { findFirst: jest.fn() } } }));

const findFirst = db.member.findFirst as jest.Mock;

const sessionAuth: AuthContext = {
  organizationId: 'org_1',
  authType: 'session',
  isApiKey: false,
  isPlatformAdmin: false,
  userId: 'usr_1',
  userRoles: ['admin'],
};

describe('Novu subscriber credentials', () => {
  const service = new NovuSubscriberService();
  const controller = new NovuSubscriberController(service);
  const originalKey = process.env.NOVU_API_KEY;

  beforeEach(() => {
    findFirst.mockReset();
    process.env.NOVU_API_KEY = 'novu-secret';
  });

  afterAll(() => {
    process.env.NOVU_API_KEY = originalKey;
  });

  it('returns the HMAC-SHA256 hex of the user-org subscriber id for a session member', async () => {
    findFirst.mockResolvedValue({ id: 'mem_1' });

    const result = await controller.getSubscriber(sessionAuth);

    expect(result).toEqual({
      subscriberId: 'usr_1-org_1',
      subscriberHash: createHmac('sha256', 'novu-secret')
        .update('usr_1-org_1')
        .digest('hex'),
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'usr_1',
          organizationId: 'org_1',
          isActive: true,
          deactivated: false,
        },
      }),
    );
  });

  it('refuses a caller that is not an active member of the organization', async () => {
    findFirst.mockResolvedValue(null);

    await expect(controller.getSubscriber(sessionAuth)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('refuses API key callers without a user', async () => {
    await expect(
      controller.getSubscriber({
        ...sessionAuth,
        authType: 'api-key',
        isApiKey: true,
        userId: undefined,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('applies the session-only guard so API key and service tokens are refused', () => {
    const guards: unknown[] =
      Reflect.getMetadata(GUARDS_METADATA, NovuSubscriberController) ?? [];
    expect(guards).toContain(SessionOnlyGuard);

    const guard = new SessionOnlyGuard();
    const contextFor = (request: object) =>
      ({
        switchToHttp: () => ({ getRequest: () => request }),
      }) as unknown as ExecutionContext;
    expect(() => guard.canActivate(contextFor({ isApiKey: true }))).toThrow(
      ForbiddenException,
    );
    expect(() =>
      guard.canActivate(contextFor({ isServiceToken: true })),
    ).toThrow(ForbiddenException);
  });

  it('returns a null hash when Novu is not configured', async () => {
    delete process.env.NOVU_API_KEY;
    findFirst.mockResolvedValue({ id: 'mem_1' });

    await expect(controller.getSubscriber(sessionAuth)).resolves.toEqual({
      subscriberId: 'usr_1-org_1',
      subscriberHash: null,
    });
  });
});

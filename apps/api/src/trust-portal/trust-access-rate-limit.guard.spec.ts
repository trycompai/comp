import { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';

const mockLimit = jest.fn();
const mockGetRemaining = jest.fn();

type MockLimiter = { prefix: string; limiter: { tokens: number } };

jest.mock('@upstash/ratelimit', () => ({
  Ratelimit: class {
    static slidingWindow = (tokens: number) => ({ tokens });
    prefix: string;
    limiter: { tokens: number };
    constructor(opts: MockLimiter) {
      this.prefix = opts.prefix;
      this.limiter = opts.limiter;
    }
    limit = mockLimit;
    getRemaining = mockGetRemaining;
  },
}));
jest.mock('@upstash/redis', () => ({ Redis: class {} }));

jest.mock('@db', () => ({
  db: { trust: { findUnique: jest.fn() } },
  Prisma: {},
  TrustFramework: {},
}));

jest.mock('./trust-access.service', () => ({
  TrustAccessService: class {},
}));
jest.mock('../auth/hybrid-auth.guard', () => ({ HybridAuthGuard: class {} }));
jest.mock('../auth/permission.guard', () => ({ PermissionGuard: class {} }));

// The module builds its limiters at import time from the Upstash env vars,
// so both must be set before the deferred require below.
process.env.UPSTASH_REDIS_REST_URL ??= 'https://example.test';
process.env.UPSTASH_REDIS_REST_TOKEN ??= 'token';

/* eslint-disable @typescript-eslint/no-require-imports -- deferred on purpose; see above */
const { TrustAccessRateLimitGuard, TrustAccessReclaimRateLimitGuard } =
  require('./trust-access-rate-limit.guard') as typeof import('./trust-access-rate-limit.guard');
const { TrustAccessController } =
  require('./trust-access.controller') as typeof import('./trust-access.controller');
const { db } = require('@db') as {
  db: { trust: { findUnique: jest.Mock } };
};
/* eslint-enable @typescript-eslint/no-require-imports */

function buildContext({
  body,
  params,
  ip,
}: {
  body?: Record<string, unknown>;
  params?: Record<string, string>;
  ip?: string;
}): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        body: body ?? {},
        params: params ?? {},
        ip,
        headers: {},
        socket: { remoteAddress: ip },
      }),
    }),
  } as unknown as ExecutionContext;
}

const visitor = () =>
  buildContext({
    body: { email: 'jane@company.com' },
    params: { friendlyUrl: 'comp-ai' },
    ip: '1.2.3.4',
  });

describe('TrustAccessRateLimitGuard', () => {
  let guard: InstanceType<typeof TrustAccessRateLimitGuard>;

  beforeEach(() => {
    guard = new TrustAccessRateLimitGuard();
    jest.clearAllMocks();
    db.trust.findUnique.mockResolvedValue({ organizationId: 'org_1' });
    mockLimit.mockResolvedValue({ success: true });
    mockGetRemaining.mockResolvedValue({ remaining: 1 });
  });

  it('guards the public access-request and reclaim routes', () => {
    const guardsOf = (method: keyof InstanceType<typeof TrustAccessController>) =>
      Reflect.getMetadata(
        GUARDS_METADATA,
        TrustAccessController.prototype[method],
      );

    expect(guardsOf('createAccessRequest')).toEqual([
      TrustAccessRateLimitGuard,
    ]);
    expect(guardsOf('reclaimAccess')).toEqual([
      TrustAccessReclaimRateLimitGuard,
    ]);
  });

  it('allows when every bucket is under the limit', async () => {
    await expect(guard.canActivate(visitor())).resolves.toBe(true);
  });

  it('allows when the route ID resolves to nothing (service will 404)', async () => {
    db.trust.findUnique.mockResolvedValue(null);

    await expect(guard.canActivate(visitor())).resolves.toBe(true);
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('allows when there is nothing stable to key on', async () => {
    const context = buildContext({ params: { friendlyUrl: 'comp-ai' } });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(mockLimit).not.toHaveBeenCalled();
  });

  it('keys email buckets on org + lowercased email and IP buckets on org + IP', async () => {
    const context = buildContext({
      body: { email: 'Jane@Company.com ' },
      params: { friendlyUrl: 'comp-ai' },
      ip: '1.2.3.4',
    });

    await guard.canActivate(context);

    expect(mockLimit).toHaveBeenCalledWith('org_1:jane@company.com');
    expect(mockLimit).toHaveBeenCalledWith('org_1:ip:1.2.3.4');
    expect(mockLimit).not.toHaveBeenCalledWith('1.2.3.4');
    expect(mockLimit).toHaveBeenCalledTimes(6);
  });

  it.each([
    ['the per-minute email bucket', 0],
    ['the per-minute IP bucket', 3],
  ])(
    'answers 429 when %s is spent, without counting the request',
    async (_name, spentIndex) => {
      mockGetRemaining.mockImplementation(() =>
        Promise.resolve({
          remaining:
            mockGetRemaining.mock.calls.length - 1 === spentIndex ? 0 : 1,
        }),
      );

      await expect(guard.canActivate(visitor())).rejects.toMatchObject({
        status: 429,
      });
      expect(mockLimit).not.toHaveBeenCalled();
    },
  );

  it('answers 429 when a bucket fills between the read and the count', async () => {
    mockLimit
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false });

    await expect(guard.canActivate(visitor())).rejects.toMatchObject({
      status: 429,
    });
  });

  it('resolves an organization ID passed instead of a friendly URL', async () => {
    db.trust.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ organizationId: 'org_1' });
    const context = buildContext({
      body: { email: 'jane@company.com' },
      params: { friendlyUrl: 'org_1' },
      ip: '1.2.3.4',
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(db.trust.findUnique).toHaveBeenNthCalledWith(2, {
      where: { organizationId: 'org_1' },
      select: { organizationId: true },
    });
  });

  it('fails open when Redis is unreachable', async () => {
    mockGetRemaining.mockRejectedValue(new Error('ECONNREFUSED'));
    mockLimit.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(guard.canActivate(visitor())).resolves.toBe(true);
  });

  it('leaves room for a submit and a retry, and gives reclaim its own buckets', async () => {
    const limits = () =>
      Object.fromEntries(
        mockLimit.mock.contexts.map((limiter: MockLimiter) => [
          limiter.prefix,
          limiter.limiter.tokens,
        ]),
      );

    await guard.canActivate(visitor());
    const request = limits();
    mockLimit.mockClear();
    await new TrustAccessReclaimRateLimitGuard().canActivate(visitor());
    const reclaim = limits();

    expect(request).toEqual({
      'ratelimit:trust-access:email-org:1m': 2,
      'ratelimit:trust-access:email-org:1h': 5,
      'ratelimit:trust-access:email-org:1d': 10,
      'ratelimit:trust-access:ip:1m': 3,
      'ratelimit:trust-access:ip:1h': 20,
      'ratelimit:trust-access:ip:1d': 50,
    });
    expect(reclaim).toEqual({
      'ratelimit:trust-access-reclaim:email-org:1m': 2,
      'ratelimit:trust-access-reclaim:email-org:1h': 5,
      'ratelimit:trust-access-reclaim:email-org:1d': 10,
      'ratelimit:trust-access-reclaim:ip:1m': 5,
      'ratelimit:trust-access-reclaim:ip:1h': 20,
      'ratelimit:trust-access-reclaim:ip:1d': 50,
    });
  });
});

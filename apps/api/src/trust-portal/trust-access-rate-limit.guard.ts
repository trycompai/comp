import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { db } from '@db';

const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

const redis =
  upstashUrl && upstashToken
    ? new Redis({ url: upstashUrl, token: upstashToken })
    : null;

type Duration = Parameters<typeof Ratelimit.slidingWindow>[1];

type Bucket = {
  scope: 'email-org' | 'ip';
  limit: number;
  window: Duration;
  label: string;
};

// The per-minute limits leave room for a visitor to submit and retry once.
const REQUEST_BUCKETS: ReadonlyArray<Bucket> = [
  { scope: 'email-org', limit: 2, window: '60 s', label: '1m' },
  { scope: 'email-org', limit: 5, window: '1 h', label: '1h' },
  { scope: 'email-org', limit: 10, window: '1 d', label: '1d' },
  { scope: 'ip', limit: 3, window: '60 s', label: '1m' },
  { scope: 'ip', limit: 20, window: '1 h', label: '1h' },
  { scope: 'ip', limit: 50, window: '1 d', label: '1d' },
];

// Reclaim allows 5/min per IP so colleagues behind one office IP are not
// turned away; the per-email buckets already bound the inbox.
const RECLAIM_BUCKETS = REQUEST_BUCKETS.map((bucket) =>
  bucket.scope === 'ip' && bucket.label === '1m'
    ? { ...bucket, limit: 5 }
    : bucket,
);

function buildLimiters({
  prefix,
  buckets,
}: {
  prefix: string;
  buckets: ReadonlyArray<Bucket>;
}) {
  return buckets.map(({ scope, limit, window, label }) => ({
    scope,
    ratelimit: redis
      ? new Ratelimit({
          redis,
          limiter: Ratelimit.slidingWindow(limit, window),
          prefix: `${prefix}:${scope}:${label}`,
        })
      : null,
  }));
}

/**
 * Anti-spam throttle for the public trust-access form, on two axes with
 * atomic Redis sliding windows shared across API instances:
 *
 * - email + org: 2/min, 5/hour, 10/day
 * - IP + org: 3/min, 20/hour, 50/day. Per portal, so visitors who share
 *   an egress IP on one portal never block another portal's visitors.
 *   `request.ip` is the caller only because main.ts trusts one proxy hop.
 *
 * Fails open if Upstash is unconfigured or unreachable: the global
 * ThrottlerGuard still bounds the blast radius, and a Redis outage must not
 * take down every trust portal request form.
 */
@Injectable()
export class TrustAccessRateLimitGuard implements CanActivate {
  protected readonly limiters = buildLimiters({
    prefix: 'ratelimit:trust-access',
    buckets: REQUEST_BUCKETS,
  });

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      ip?: string;
      socket?: { remoteAddress?: string };
      params?: Record<string, string>;
      body?: { email?: unknown };
    }>();

    const email =
      typeof request.body?.email === 'string'
        ? request.body.email.trim().toLowerCase()
        : undefined;
    const ip = request.ip ?? request.socket?.remoteAddress;
    const friendlyUrl = request.params?.friendlyUrl;

    if (!email && !ip) return true;
    if (!friendlyUrl || !redis) return true;

    const trust =
      (await db.trust.findUnique({
        where: { friendlyUrl },
        select: { organizationId: true },
      })) ??
      (await db.trust.findUnique({
        where: { organizationId: friendlyUrl },
        select: { organizationId: true },
      }));
    const organizationId = trust?.organizationId;

    // Unknown route IDs skip the limiter; the service 404s those.
    if (!organizationId) return true;

    const buckets = this.limiters.flatMap(({ scope, ratelimit }) => {
      const key =
        scope === 'email-org'
          ? email
            ? `${organizationId}:${email}`
            : undefined
          : ip
            ? `${organizationId}:ip:${ip}`
            : undefined;
      return key && ratelimit ? [{ ratelimit, key }] : [];
    });

    // Read every bucket before counting the request in any of them, so a
    // rejected retry does not spend the hourly and daily allowance.
    const readable = await Promise.all(
      buckets.map(({ ratelimit, key }) =>
        ratelimit
          .getRemaining(key)
          .then(({ remaining }) => remaining > 0)
          .catch(() => true),
      ),
    );
    if (readable.some((allowed) => !allowed)) {
      throw TrustAccessRateLimitGuard.tooManyRequests();
    }

    // limit() stays the atomic check, so concurrent bursts that all passed
    // the read are still capped per bucket.
    const counted = await Promise.all(
      buckets.map(({ ratelimit, key }) =>
        ratelimit
          .limit(key)
          .then(({ success }) => success)
          .catch(() => true),
      ),
    );
    if (counted.some((allowed) => !allowed)) {
      throw TrustAccessRateLimitGuard.tooManyRequests();
    }

    return true;
  }

  private static tooManyRequests() {
    return new HttpException(
      'Too many requests. Please try again later.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/**
 * The same throttle for the public reclaim-access route, with separate
 * buckets and a looser per-minute IP limit.
 */
@Injectable()
export class TrustAccessReclaimRateLimitGuard extends TrustAccessRateLimitGuard {
  protected override readonly limiters = buildLimiters({
    prefix: 'ratelimit:trust-access-reclaim',
    buckets: RECLAIM_BUCKETS,
  });
}

import 'server-only';

import { env } from '@/env.mjs';
import { client } from '@trycompai/kv';
import { Ratelimit } from '@upstash/ratelimit';

export const AI_RATE_LIMIT = { limit: 20, windowSeconds: 60 } as const;

type LimitResult = { success: boolean };

const upstashLimiters = new Map<string, Ratelimit>();
const memoryWindows = new Map<string, { count: number; resetAt: number }>();
const MAX_MEMORY_KEYS = 10_000;

function getUpstashLimiter({ limit, windowSeconds }: { limit: number; windowSeconds: number }) {
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return null;
  const cacheKey = `${limit}:${windowSeconds}`;
  const cached = upstashLimiters.get(cacheKey);
  if (cached) return cached;
  const limiter = new Ratelimit({
    redis: client,
    limiter: Ratelimit.slidingWindow(limit, `${windowSeconds} s`),
    prefix: 'ratelimit:ai',
  });
  upstashLimiters.set(cacheKey, limiter);
  return limiter;
}

function pruneMemoryWindows(now: number) {
  if (memoryWindows.size < MAX_MEMORY_KEYS) return;
  for (const [key, window] of memoryWindows) {
    if (window.resetAt <= now) memoryWindows.delete(key);
  }
}

/** In-process fixed window, used when no shared store is configured or reachable. */
export function limitInMemory({
  key,
  limit,
  windowSeconds,
  now = Date.now(),
}: {
  key: string;
  limit: number;
  windowSeconds: number;
  now?: number;
}): LimitResult {
  pruneMemoryWindows(now);
  const current = memoryWindows.get(key);
  if (!current || current.resetAt <= now) {
    memoryWindows.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return { success: true };
  }
  if (current.count >= limit) return { success: false };
  current.count += 1;
  return { success: true };
}

export function resetInMemoryAiRateLimit() {
  memoryWindows.clear();
}

/**
 * Per-user abuse limit for routes that call a paid model. It never switches
 * itself off: without Upstash, or when Upstash fails, it limits in process.
 */
export async function limitAiRequest({
  route,
  userId,
  limit = AI_RATE_LIMIT.limit,
  windowSeconds = AI_RATE_LIMIT.windowSeconds,
}: {
  route: string;
  userId: string;
  limit?: number;
  windowSeconds?: number;
}): Promise<LimitResult> {
  const key = `${route}:${userId}`;
  const upstash = getUpstashLimiter({ limit, windowSeconds });
  if (upstash) {
    try {
      const { success } = await upstash.limit(key);
      return { success };
    } catch (error) {
      console.error('[ai-rate-limit] Upstash limiter failed, using in-process limit:', error);
    }
  }
  return limitInMemory({ key, limit, windowSeconds });
}

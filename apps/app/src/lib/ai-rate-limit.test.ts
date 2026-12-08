import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/env.mjs', () => ({ env: {} }));
vi.mock('@trycompai/kv', () => ({ client: {} }));

import { limitAiRequest, limitInMemory, resetInMemoryAiRateLimit } from './ai-rate-limit';

describe('ai-rate-limit', () => {
  beforeEach(() => resetInMemoryAiRateLimit());

  it('limits in process when Upstash is not configured', async () => {
    for (let i = 0; i < 3; i++) {
      expect(await limitAiRequest({ route: 'r', userId: 'u', limit: 3 })).toEqual({
        success: true,
      });
    }
    expect(await limitAiRequest({ route: 'r', userId: 'u', limit: 3 })).toEqual({
      success: false,
    });
    expect(await limitAiRequest({ route: 'r', userId: 'other', limit: 3 })).toEqual({
      success: true,
    });
    expect(await limitAiRequest({ route: 'other', userId: 'u', limit: 3 })).toEqual({
      success: true,
    });
  });

  it('opens a new window after the old one ends', () => {
    const args = { key: 'k', limit: 1, windowSeconds: 60 };
    expect(limitInMemory({ ...args, now: 0 }).success).toBe(true);
    expect(limitInMemory({ ...args, now: 59_000 }).success).toBe(false);
    expect(limitInMemory({ ...args, now: 60_000 }).success).toBe(true);
  });
});

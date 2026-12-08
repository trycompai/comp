import { vi } from 'vitest';

const { store, mockGetSession } = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  mockGetSession: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('@/utils/auth', () => ({ auth: { api: { getSession: mockGetSession } } }));
vi.mock('@trycompai/kv', () => ({
  client: {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }),
    del: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  },
}));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSetupSession, getSetupSession } from '../lib/setup-session';
import { updateSetupSessionAction } from './setup-session-actions';

describe('setup session security', () => {
  beforeEach(() => {
    store.clear();
    mockGetSession.mockReset();
  });

  it('lib is not a Server Action module and is server-only', () => {
    const source = readFileSync(join(__dirname, '../lib/setup-session.ts'), 'utf8');
    expect(source).not.toMatch(/['"]use server['"]/);
    expect(source).toMatch(/^import 'server-only';/);
  });

  it('client hook writes through the guarded action, not the raw helper', () => {
    const source = readFileSync(join(__dirname, '../hooks/useOnboardingForm.ts'), 'utf8');
    expect(source).not.toMatch(/lib\/setup-session/);
    expect(source).toMatch(/updateSetupSessionAction/);
  });

  it('generates UUID setup ids without a timestamp', async () => {
    const session = await createSetupSession('user_1');
    expect(session.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('rejects unauthenticated callers', async () => {
    const { id } = await createSetupSession('user_1');
    mockGetSession.mockResolvedValue(null);
    await expect(updateSetupSessionAction(id, { currentStep: 'x' })).rejects.toThrow(
      'Not authenticated',
    );
  });

  it("rejects updates to another user's setup session", async () => {
    const { id } = await createSetupSession('user_1');
    mockGetSession.mockResolvedValue({ user: { id: 'user_2' } });
    await expect(updateSetupSessionAction(id, { currentStep: 'x' })).rejects.toThrow(
      'Invalid setup session',
    );
    expect((await getSetupSession(id))?.currentStep).toBe('start');
  });

  it('ignores userId, organizationId and expiresAt in updates', async () => {
    const created = await createSetupSession('user_1');
    mockGetSession.mockResolvedValue({ user: { id: 'user_1' } });
    const updated = await updateSetupSessionAction(created.id, {
      currentStep: 'step2',
      userId: 'attacker',
      organizationId: 'org_x',
      expiresAt: Number.MAX_SAFE_INTEGER,
    });
    expect(updated?.currentStep).toBe('step2');
    expect(updated?.userId).toBe('user_1');
    expect(updated?.organizationId).toBeUndefined();
    expect(updated?.expiresAt).toBe(created.expiresAt);
  });
});

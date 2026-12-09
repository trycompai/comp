import { describe, expect, it, vi } from 'vitest';

const { replayIntegration, init } = vi.hoisted(() => ({
  replayIntegration: vi.fn((options: unknown) => ({ name: 'Replay', options })),
  init: vi.fn(),
}));

vi.mock('@sentry/nextjs', () => ({
  init,
  replayIntegration,
  captureRouterTransitionStart: vi.fn(),
}));
vi.mock('botid/client/core', () => ({ initBotId: vi.fn() }));

describe('Sentry client replay configuration', () => {
  it('masks all text and blocks all media in session replays', async () => {
    await import('./instrumentation-client');

    expect(replayIntegration).toHaveBeenCalledTimes(1);
    expect(replayIntegration.mock.calls[0][0]).toMatchObject({
      maskAllText: true,
      blockAllMedia: true,
    });
    expect(replayIntegration.mock.calls[0][0]).not.toHaveProperty('maskAllInputs', false);
    expect(replayIntegration.mock.calls[0][0]).not.toHaveProperty('unmask');
  });
});

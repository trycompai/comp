import { describe, expect, it, vi } from 'vitest';
import {
  createVisibleDecisionGuard,
  MIN_VISIBLE_MS,
  type VisibilityEntry,
  type VisibilityObserverFactory,
} from './visible-decision';

function setup(params: { isSupported?: boolean } = {}) {
  let clock = 0;
  let report: ((entries: VisibilityEntry[]) => void) | null = null;
  const disconnect = vi.fn();
  const createObserver: VisibilityObserverFactory = (callback, options) => {
    expect(options.trackVisibility).toBe(true);
    report = callback;
    return { observe: () => undefined, disconnect };
  };
  const guard = createVisibleDecisionGuard({
    element: document.createElement('button'),
    now: () => clock,
    isSupported: params.isSupported ?? true,
    createObserver,
  });
  return {
    guard,
    disconnect,
    advance: (ms: number) => {
      clock += ms;
    },
    report: (isVisible: boolean) => report?.([{ isVisible, time: clock }]),
  };
}

const trusted = { isTrusted: true } as Event;
const untrusted = { isTrusted: false } as Event;

describe('visible decision guard', () => {
  it('accepts a trusted click after the control was visible for the read interval', () => {
    const { guard, advance, report } = setup();
    report(true);
    advance(MIN_VISIBLE_MS);
    expect(guard.allows(trusted)).toBe(true);
  });

  it('refuses while the browser reports the control as not visible', () => {
    const { guard, advance, report } = setup();
    report(false);
    advance(MIN_VISIBLE_MS * 4);
    expect(guard.allows(trusted)).toBe(false);
  });

  it('refuses before any visibility report arrives', () => {
    const { guard, advance } = setup();
    advance(MIN_VISIBLE_MS * 4);
    expect(guard.allows(trusted)).toBe(false);
  });

  it('refuses when visible for less than the read interval', () => {
    const { guard, advance, report } = setup();
    report(true);
    advance(MIN_VISIBLE_MS - 1);
    expect(guard.allows(trusted)).toBe(false);
  });

  it('restarts the interval after the control was hidden', () => {
    const { guard, advance, report } = setup();
    report(true);
    advance(MIN_VISIBLE_MS * 2);
    report(false);
    report(true);
    advance(100);
    expect(guard.allows(trusted)).toBe(false);
  });

  it('refuses when visibility tracking is unsupported', () => {
    const { guard, advance } = setup({ isSupported: false });
    advance(MIN_VISIBLE_MS * 4);
    expect(guard.allows(trusted)).toBe(false);
  });

  it('refuses an untrusted event', () => {
    const { guard, advance, report } = setup();
    report(true);
    advance(MIN_VISIBLE_MS);
    expect(guard.allows(untrusted)).toBe(false);
  });

  it('disconnects the observer', () => {
    const { guard, disconnect } = setup();
    guard.disconnect();
    expect(disconnect).toHaveBeenCalled();
  });
});

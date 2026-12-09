// Accepts an in-page decision only when the browser reports the control as
// visible (IntersectionObserver v2) without a break for a read interval before
// the click. IOv2 sets `isVisible` false when the control is covered (also by
// pointer-events: none overlays), faded or filtered by an ancestor, or
// transformed beyond a 2D translation.

export const MIN_VISIBLE_MS = 500;
const OBSERVER_DELAY_MS = 100;

export interface VisibilityEntry {
  isVisible?: boolean;
  time: number;
}

export interface VisibilityObserver {
  observe(target: Element): void;
  disconnect(): void;
}

export type VisibilityObserverFactory = (
  callback: (entries: VisibilityEntry[]) => void,
  options: { trackVisibility: true; delay: number; threshold: number },
) => VisibilityObserver;

export interface VisibleDecisionGuard {
  allows(event: Event): boolean;
  disconnect(): void;
}

export function supportsVisibilityTracking(): boolean {
  return (
    typeof IntersectionObserverEntry !== 'undefined' &&
    'isVisible' in IntersectionObserverEntry.prototype
  );
}

function defaultObserverFactory(): VisibilityObserverFactory {
  return (callback, options) =>
    new IntersectionObserver((entries) => callback(entries), options);
}

export function createVisibleDecisionGuard(params: {
  element: Element;
  minVisibleMs?: number;
  now?: () => number;
  isSupported?: boolean;
  createObserver?: VisibilityObserverFactory;
}): VisibleDecisionGuard {
  const minVisibleMs = params.minVisibleMs ?? MIN_VISIBLE_MS;
  const now = params.now ?? (() => performance.now());
  const isSupported = params.isSupported ?? supportsVisibilityTracking();
  if (!isSupported) {
    return { allows: () => false, disconnect: () => undefined };
  }

  let visibleSince: number | null = null;
  const createObserver = params.createObserver ?? defaultObserverFactory();
  const observer = createObserver(
    (entries) => {
      const latest = entries[entries.length - 1];
      if (!latest) return;
      if (latest.isVisible !== true) {
        visibleSince = null;
        return;
      }
      visibleSince ??= latest.time;
    },
    { trackVisibility: true, delay: OBSERVER_DELAY_MS, threshold: 1 },
  );
  observer.observe(params.element);

  return {
    allows(event) {
      if (!event.isTrusted) return false;
      if (visibleSince === null) return false;
      return now() - visibleSince >= minVisibleMs;
    },
    disconnect: () => observer.disconnect(),
  };
}

export function bindVisibleDecision(params: {
  element: Element;
  onAccept(): void;
  onRefuse(): void;
}): VisibleDecisionGuard {
  const guard = createVisibleDecisionGuard({ element: params.element });
  params.element.addEventListener('click', (event) => {
    if (guard.allows(event)) params.onAccept();
    else params.onRefuse();
  });
  return guard;
}

import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageResponse } from './message';

describe('MessageResponse images', () => {
  it('renders no img for a remote image reference', async () => {
    const { container, findByText } = render(
      <MessageResponse>{'Done. ![leak](https://evil.example/a.png?d=secret)'}</MessageResponse>,
    );
    await findByText(/Done\./);
    expect(container.querySelector('img[src*="evil.example"]')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('never loads a protocol-relative image from another host', async () => {
    const { container, findByText } = render(
      <MessageResponse>{'Hi ![x](//evil.example/a.png)'}</MessageResponse>,
    );
    await findByText(/Hi/);
    expect(container.innerHTML).not.toContain('evil.example');
  });

  it('keeps links working', async () => {
    const { findByText } = render(
      <MessageResponse>{'See [docs](https://trycomp.ai/docs)'}</MessageResponse>,
    );
    expect(await findByText('docs')).toBeTruthy();
  });
});

describe('MessageResponse diagrams', () => {
  beforeEach(() => {
    // Diagrams render when they scroll into view. jsdom has no IntersectionObserver.
    class VisibleObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly scrollMargin = '';
      readonly thresholds = [];

      constructor(private readonly callback: IntersectionObserverCallback) {}

      observe(target: Element) {
        const rect = target.getBoundingClientRect();
        const entry: IntersectionObserverEntry = {
          target,
          isIntersecting: true,
          intersectionRatio: 1,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
          time: 0,
        };
        this.callback([entry], this);
      }

      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }

    vi.stubGlobal('IntersectionObserver', VisibleObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders a mermaid diagram with its shapes, labels and styles', async () => {
    const source = ['```mermaid', 'pie title Controls', '  "Done" : 70', '  "Open" : 30', '```'];
    const { container } = render(<MessageResponse>{source.join('\n')}</MessageResponse>);

    const svg = await vi.waitFor(
      () => {
        const element = container.querySelector('svg[aria-roledescription="pie"]');
        if (!element) throw new Error('The diagram is not rendered yet');
        return element;
      },
      { timeout: 10_000 },
    );

    expect(svg.querySelector('.pieTitleText')?.textContent).toBe('Controls');
    expect([...svg.querySelectorAll('.legend text')].map((label) => label.textContent)).toEqual([
      'Done',
      'Open',
    ]);
    expect(svg.querySelectorAll('path.pieCircle')).toHaveLength(2);
    expect(svg.querySelector('style')?.textContent).toContain('.pieCircle');
  }, 15_000);
});

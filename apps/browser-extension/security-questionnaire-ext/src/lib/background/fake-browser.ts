import { vi } from 'vitest';

// In-memory stand-in for the parts of `wxt/browser` the background uses.
export function createFakeBrowser() {
  const session = new Map<string, unknown>();
  const tabUrls = new Map<number, string>();
  const sentMessages: unknown[] = [];
  const browser = {
    runtime: {
      id: 'ext-id',
      getURL: (path: string) => `chrome-extension://ext-id${path}`,
      sendMessage: vi.fn(async (message: unknown) => {
        sentMessages.push(message);
      }),
    },
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: session.get(key) })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) session.set(key, value);
        }),
        remove: vi.fn(async (key: string) => {
          session.delete(key);
        }),
      },
    },
    tabs: {
      get: vi.fn(async (tabId: number) => {
        const url = tabUrls.get(tabId);
        if (url === undefined) throw new Error('No tab with id');
        return { id: tabId, url };
      }),
      onUpdated: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
  };
  return { browser, session, tabUrls, sentMessages };
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeBrowser } from './fake-browser';
import { isExtensionPageSender } from './sender';
import { MAX_QUESTION_CHARS, MAX_SYNCED_QUESTIONS } from '../question-bounds';

const fake = vi.hoisted(() => ({ current: null as ReturnType<typeof createFakeBrowser> | null }));
vi.mock('wxt/browser', () => ({
  get browser() {
    return fake.current?.browser;
  },
}));

const setConfirmedDomain = vi.fn();
const generateAnswer = vi.fn();
vi.mock('../storage', () => ({
  setConfirmedDomain: (params: unknown) => setConfirmedDomain(params),
  getSelectedOrganizationId: async () => 'org_a',
  getDetectionEnabled: async () => true,
  setDetectionEnabled: async () => undefined,
  isDomainConfirmed: async () => false,
}));
vi.mock('../api', () => ({
  generateAnswer: (params: unknown) => generateAnswer(params),
}));

const { handleBackgroundRequest } = await import('./handlers');
const { loadTabQueue, saveTabQueue } = await import('./queue-store');

beforeEach(() => {
  fake.current = createFakeBrowser();
  setConfirmedDomain.mockReset();
  generateAnswer.mockReset();
});

describe('extension page sender', () => {
  const origin = 'chrome-extension://ext-id/';
  it('accepts the side panel', () => {
    expect(isExtensionPageSender({
      sender: { id: 'ext-id', url: `${origin}sidepanel.html` },
      extensionId: 'ext-id',
      extensionOrigin: origin,
    })).toBe(true);
  });

  it('refuses a content script, which always carries a tab', () => {
    expect(isExtensionPageSender({
      sender: { id: 'ext-id', url: 'https://vendor.example/', tab: { id: 3 } },
      extensionId: 'ext-id',
      extensionOrigin: origin,
    })).toBe(false);
  });

  it('refuses a sender outside the extension origin', () => {
    expect(isExtensionPageSender({
      sender: { id: 'ext-id', url: 'https://vendor.example/' },
      extensionId: 'ext-id',
      extensionOrigin: origin,
    })).toBe(false);
  });
});

describe('domain confirmation', () => {
  const request = {
    type: 'comp:confirm-domain',
    host: 'vendor.example',
    organizationId: 'org_a',
  } as const;

  it('does not store a domain confirmed from a content script', async () => {
    const response = await handleBackgroundRequest({
      request,
      senderTabId: 3,
      senderIsExtensionPage: false,
    });
    expect(response).toMatchObject({ ok: false });
    expect(setConfirmedDomain).not.toHaveBeenCalled();
  });

  it('stores a domain confirmed from the side panel', async () => {
    await handleBackgroundRequest({ request, senderTabId: null, senderIsExtensionPage: true });
    expect(setConfirmedDomain).toHaveBeenCalled();
  });

  it('makes no answer request for a free-form question from a content script', async () => {
    const response = await handleBackgroundRequest({
      request: { type: 'comp:generate-answer', question: 'Q', questionIndex: 0, totalQuestions: 1 },
      senderTabId: 3,
      senderIsExtensionPage: false,
    });
    expect(response).toMatchObject({ ok: false });
    expect(generateAnswer).not.toHaveBeenCalled();
  });
});

describe('question sync', () => {
  it('bounds item count and text length', async () => {
    const questions = Array.from({ length: MAX_SYNCED_QUESTIONS + 50 }, (_, index) => ({
      id: `comp-sq-${index}`,
      question: 'q'.repeat(MAX_QUESTION_CHARS * 5),
      value: 'v'.repeat(1_000_000),
      isEmpty: false,
      tag: 'textarea',
    }));
    await handleBackgroundRequest({
      request: {
        type: 'comp:sync-questions',
        url: 'https://vendor.example/form',
        host: 'vendor.example',
        surface: 'generic',
        questions,
      },
      senderTabId: 4,
      senderIsExtensionPage: false,
    });
    const queue = await loadTabQueue(4);
    expect(queue?.items).toHaveLength(MAX_SYNCED_QUESTIONS);
    expect(queue?.items[0]?.question).toHaveLength(MAX_QUESTION_CHARS);
    expect(JSON.stringify(queue).length).toBeLessThan(5_000_000);
  });

  it('drops the old queue when a sync for another scope fails to save', async () => {
    await saveTabQueue({
      tabId: 4,
      url: 'https://vendor.example/form',
      host: 'vendor.example',
      surface: 'generic',
      sheetMapping: null,
      organizationId: 'org_a',
      selectedItemId: null,
      staleDraftCount: 0,
      updatedAt: 0,
      items: [],
    });
    fake.current?.browser.storage.session.set.mockRejectedValueOnce(new Error('QUOTA_BYTES'));

    await expect(handleBackgroundRequest({
      request: {
        type: 'comp:sync-questions',
        url: 'https://other.example/form',
        host: 'other.example',
        surface: 'generic',
        questions: [],
      },
      senderTabId: 4,
      senderIsExtensionPage: false,
    })).rejects.toThrow('QUOTA_BYTES');
    expect(await loadTabQueue(4)).toBeNull();
  });
});

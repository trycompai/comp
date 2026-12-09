import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TabQuestionQueue } from '../types';
import { createFakeBrowser } from './fake-browser';

const fake = vi.hoisted(() => ({ current: null as ReturnType<typeof createFakeBrowser> | null }));
vi.mock('wxt/browser', () => ({
  get browser() {
    return fake.current?.browser;
  },
}));

const ensureActiveOrganization = vi.fn();
vi.mock('./auth', () => ({
  ensureActiveOrganization: () => ensureActiveOrganization(),
}));
const isDomainConfirmed = vi.fn();
vi.mock('../storage', () => ({
  isDomainConfirmed: (params: unknown) => isDomainConfirmed(params),
}));
const insertAnswersIntoTab = vi.fn();
vi.mock('./insert-answers', () => ({
  insertAnswersIntoTab: (params: unknown) => insertAnswersIntoTab(params),
}));
const insertAnswersWithGoogleSheetsApi = vi.fn();
vi.mock('./google-sheets-api', () => ({
  insertAnswersWithGoogleSheetsApi: (params: unknown) =>
    insertAnswersWithGoogleSheetsApi(params),
}));

const { handleQueueAction } = await import('./queue-actions');
const { loadTabQueue, saveTabQueue } = await import('./queue-store');
const { handleTabUrlChange, PAGE_CHANGED_ERROR } = await import('./tab-scope');

const QUEUE_URL = 'https://vendor.example/security?form=1';
const SHEET_URL = 'https://docs.google.com/spreadsheets/d/sheet_1/edit#gid=10';

function approvedQueue(url = QUEUE_URL): TabQuestionQueue {
  return {
    tabId: 7,
    url,
    host: new URL(url).host,
    surface: url === SHEET_URL ? 'sheets' : 'generic',
    sheetMapping: null,
    organizationId: 'org_a',
    selectedItemId: null,
    staleDraftCount: 0,
    updatedAt: 0,
    items: [{
      id: 'comp-sq-1',
      fieldId: 'comp-sq-1',
      question: 'Do you encrypt data at rest?',
      value: '',
      isEmpty: true,
      tag: 'textarea',
      status: 'approved',
      answer: 'Yes, AES-256.',
      confidence: 'high',
      sources: [],
      edited: false,
      createdAt: 0,
      updatedAt: 0,
    }],
  };
}

beforeEach(() => {
  fake.current = createFakeBrowser();
  ensureActiveOrganization.mockReset().mockResolvedValue({
    selectedOrganizationId: 'org_a',
    organizations: [{ id: 'org_a', name: 'Org A' }],
  });
  isDomainConfirmed.mockReset().mockResolvedValue(true);
  insertAnswersIntoTab.mockReset().mockResolvedValue(['comp-sq-1']);
  insertAnswersWithGoogleSheetsApi.mockReset().mockResolvedValue(['comp-sq-1']);
});

describe('insert scope check', () => {
  it.each([
    ['insert approved', { type: 'comp:insert-approved', tabId: 7 } as const],
    ['insert single', { type: 'comp:insert-queue-item', tabId: 7, itemId: 'comp-sq-1' } as const],
  ])('%s inserts nothing and clears the queue after the tab left the scope', async (_name, request) => {
    await saveTabQueue(approvedQueue());
    fake.current?.tabUrls.set(7, 'https://other.example/form');

    await expect(handleQueueAction(request)).rejects.toThrow(PAGE_CHANGED_ERROR);

    expect(insertAnswersIntoTab).not.toHaveBeenCalled();
    expect(await loadTabQueue(7)).toBeNull();
    expect(fake.current?.sentMessages).toContainEqual({ type: 'comp:queue-updated', tabId: 7 });
  });

  it('refuses when the browser cannot report the tab URL', async () => {
    await saveTabQueue(approvedQueue());

    await expect(handleQueueAction({ type: 'comp:insert-approved', tabId: 7 }))
      .rejects.toThrow(PAGE_CHANGED_ERROR);
    expect(insertAnswersIntoTab).not.toHaveBeenCalled();
  });

  it('inserts with the approved question when the tab is still in scope', async () => {
    await saveTabQueue(approvedQueue());
    fake.current?.tabUrls.set(7, QUEUE_URL);

    const response = await handleQueueAction({ type: 'comp:insert-approved', tabId: 7 });

    expect(response).toMatchObject({ ok: true, count: 1 });
    expect(insertAnswersIntoTab).toHaveBeenCalledWith({
      tabId: 7,
      answers: [{
        fieldId: 'comp-sq-1',
        answer: 'Yes, AES-256.',
        question: 'Do you encrypt data at rest?',
      }],
    });
    expect(isDomainConfirmed).toHaveBeenCalledWith({
      host: 'vendor.example',
      organizationId: 'org_a',
    });
  });

  it('refuses sheet paste and Sheets API insert after the tab moved to another sheet', async () => {
    await saveTabQueue(approvedQueue(SHEET_URL));
    fake.current?.tabUrls.set(7, 'https://docs.google.com/spreadsheets/d/sheet_2/edit#gid=10');

    await expect(handleQueueAction({ type: 'comp:insert-sheet-api', tabId: 7 }))
      .rejects.toThrow(PAGE_CHANGED_ERROR);
    await saveTabQueue(approvedQueue(SHEET_URL));
    await expect(handleQueueAction({ type: 'comp:prepare-sheet-paste', tabId: 7 }))
      .rejects.toThrow(PAGE_CHANGED_ERROR);
    expect(insertAnswersWithGoogleSheetsApi).not.toHaveBeenCalled();
  });
});

describe('navigation watcher', () => {
  it('clears the queue on a cross-scope URL change', async () => {
    await saveTabQueue(approvedQueue());
    await handleTabUrlChange({ tabId: 7, url: 'https://other.example/form' });
    expect(await loadTabQueue(7)).toBeNull();
  });

  it('keeps the queue on a same-scope URL change', async () => {
    await saveTabQueue(approvedQueue());
    await handleTabUrlChange({ tabId: 7, url: `${QUEUE_URL}#section-2` });
    expect(await loadTabQueue(7)).not.toBeNull();
  });
});

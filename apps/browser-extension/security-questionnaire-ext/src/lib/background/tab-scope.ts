import { browser } from 'wxt/browser';
import type { TabQuestionQueue } from '../types';
import { getQueueHost, getQueueScope } from './queue-scope';
import { clearTabQueue, loadTabQueue } from './queue-store';

const UPDATE_MESSAGE = 'comp:queue-updated';
export const PAGE_CHANGED_ERROR =
  'This tab now shows a different page. Scan the page again before inserting.';

export async function readTabUrl(tabId: number): Promise<string | null> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  return tab?.url ?? null;
}

export function isSameQueueScope(params: {
  queueUrl: string;
  tabUrl: string | null;
}): boolean {
  if (!params.tabUrl) return false;
  const queueScope = getQueueScope(params.queueUrl);
  return queueScope !== null && queueScope === getQueueScope(params.tabUrl);
}

// Returns the host of the page the tab shows now. When that page is outside the
// queue's scope, the queue is dropped and nothing may be inserted.
export async function requireTabInQueueScope(params: {
  tabId: number;
  queue: TabQuestionQueue;
}): Promise<string> {
  const tabUrl = await readTabUrl(params.tabId);
  if (tabUrl && isSameQueueScope({ queueUrl: params.queue.url, tabUrl })) {
    return getQueueHost(tabUrl);
  }
  await clearQueueAndNotify(params.tabId);
  throw new Error(PAGE_CHANGED_ERROR);
}

export async function handleTabUrlChange(params: {
  tabId: number;
  url: string;
}): Promise<void> {
  const queue = await loadTabQueue(params.tabId);
  if (!queue) return;
  if (isSameQueueScope({ queueUrl: queue.url, tabUrl: params.url })) return;
  await clearQueueAndNotify(params.tabId);
}

export function setupQueueNavigationWatcher(): void {
  browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (!changeInfo.url) return;
    void handleTabUrlChange({ tabId, url: changeInfo.url }).catch(() => undefined);
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    void clearTabQueue(tabId).catch(() => undefined);
  });
}

export async function clearQueueAndNotify(tabId: number): Promise<void> {
  await clearTabQueue(tabId);
  await browser.runtime
    .sendMessage({ type: UPDATE_MESSAGE, tabId })
    .catch(() => undefined);
}

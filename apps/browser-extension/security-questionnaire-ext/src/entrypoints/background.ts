import { browser } from 'wxt/browser';
import { parseBackgroundRequest } from '../lib/messaging';
import { handleBackgroundRequest } from '../lib/background/handlers';
import { setupAuthFlowWatcher } from '../lib/background/auth';
import { setupContentScriptAutoInjection } from '../lib/background/content-script-injection';
import { setupQueueNavigationWatcher } from '../lib/background/tab-scope';
import { isExtensionPageSender } from '../lib/background/sender';

export default defineBackground(() => {
  setupAuthFlowWatcher();
  setupContentScriptAutoInjection();
  setupQueueNavigationWatcher();
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const request = parseBackgroundRequest(message);
    if (!request) return false;

    void handleBackgroundRequest({
      request,
      senderTabId: sender.tab?.id ?? null,
      senderIsExtensionPage: isExtensionPageSender({
        sender,
        extensionId: browser.runtime.id,
        extensionOrigin: browser.runtime.getURL('/'),
      }),
    })
      .then((response) => sendResponse(response))
      .catch((error: unknown) => {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : 'Unexpected error',
        });
      });

    return true;
  });
});

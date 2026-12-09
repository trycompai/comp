import { isConfirmationResponse } from '../response-guards';
import { sendRuntimeMessage } from './safe-runtime';

export class SidePanelConfirmationRequiredError extends Error {}

// The visited page can draw over and click in-page UI, so a site is never
// confirmed from here. The user confirms it in the side panel instead, and the
// background makes no API call for an unconfirmed site.
export async function sendRequiringConfirmedDomain(message: {
  type: 'comp:generate-queue-item' | 'comp:generate-all' | 'comp:insert-queue-item';
  tabId: number;
  itemId?: string;
}): Promise<unknown> {
  const response = await sendRuntimeMessage(message);
  if (response === null) return extensionReloadedResponse();
  if (!isConfirmationResponse(response)) return response;
  throw new SidePanelConfirmationRequiredError(
    `Open the Comp side panel and confirm ${response.confirmation.host} for ${response.confirmation.organizationName} before generating answers here.`,
  );
}

function extensionReloadedResponse(): { ok: false; error: string } {
  return {
    ok: false,
    error: 'Extension was reloaded. Refresh this page and try again.',
  };
}

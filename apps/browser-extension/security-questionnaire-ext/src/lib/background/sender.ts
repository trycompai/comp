export interface MessageSenderLike {
  id?: string;
  tab?: unknown;
  url?: string;
}

// Content scripts always carry `sender.tab`; the side panel and popup do not,
// and their URL is on the extension's own origin.
export function isExtensionPageSender(params: {
  sender: MessageSenderLike;
  extensionId: string;
  extensionOrigin: string;
}): boolean {
  const { sender } = params;
  if (sender.tab) return false;
  if (sender.id !== params.extensionId) return false;
  return typeof sender.url === 'string' && sender.url.startsWith(params.extensionOrigin);
}

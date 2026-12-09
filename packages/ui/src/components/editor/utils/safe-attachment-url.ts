const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Returns the URL only when it is an absolute http(s) URL, else null.
 * Attachment URLs come from document content, which a user can paste or store,
 * so a `javascript:` or `data:` URL must never reach `window.open`, `fetch` or `<img src>`.
 */
export function toSafeAttachmentUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  try {
    return ALLOWED_PROTOCOLS.has(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}

/**
 * Returns a stored attachment URL only when it is http(s) and on the app's own origin.
 * A stored URL from another host is never trusted: legitimate presigned storage URLs
 * are re-resolved from the attachment id through the API instead.
 */
export function toTrustedStoredAttachmentUrl(url: unknown): string | null {
  const safeUrl = toSafeAttachmentUrl(url);
  if (!safeUrl || typeof window === 'undefined') return null;
  return new URL(safeUrl).origin === window.location.origin ? safeUrl : null;
}

export const ATTACHMENT_WINDOW_FEATURES = 'noopener,noreferrer';
